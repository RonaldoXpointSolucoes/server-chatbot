export interface FeatureGuideSpec {
  featureNumber?: number;
  moduleGroup:
    | 'chat-header'
    | 'chat-composer'
    | 'chat-bubble'
    | 'typebot-flow'
    | 'baileys-hub-catalog'
    | 'baileys-hub-business'
    | 'baileys-hub-crm'
    | 'baileys-hub-security'
    | 'baileys-hub-profile'
    | 'system';
  moduleLabel: string;
  purpose: string;
  whereToAccess: string[];
  howToTest: string[];
  uiSnapshot: {
    screenTitle: string;
    contextElements: string[];
    targetButtonLabel: string;
    targetButtonPosition: string;
    visualPreviewVariant:
      | 'chat-header-pin'
      | 'typebot-poll'
      | 'chat-ptv-video'
      | 'chat-album'
      | 'chat-view-once'
      | 'chat-order-cart'
      | 'hub-catalog-gastrofood'
      | 'hub-business-profile'
      | 'hub-quick-replies'
      | 'hub-labels-crm'
      | 'chat-bubble-star'
      | 'chat-header-modify'
      | 'chat-history-sync'
      | 'hub-account-limits'
      | 'chat-block-contact'
      | 'hub-reject-calls'
      | 'hub-instance-profile'
      | 'hub-privacy-settings';
  };
  quickAction?: {
    label: string;
    route?: string;
    openBaileysHubTab?: 'profile' | 'business' | 'catalog' | 'shortcuts' | 'security';
    chatAction?: 'open-poll-modal' | 'open-album-modal' | 'highlight-header' | 'highlight-composer';
  };
}

export interface ReleaseNoteItem {
  id: string;
  category: 'features' | 'fixes' | 'improvements';
  title: string;
  description: string;
  tag: string;
  badgeColor: string;
  guide?: FeatureGuideSpec;
}

export interface VersionRelease {
  version: string;
  date: string;
  summary: string;
  notes: ReleaseNoteItem[];
}

/**
 * Catálogo das 18 Novidades Nativas da Baileys v7 com Mapa Mental, Print Visual Anotado,
 * Proposta de Negócio, Caminho de Acesso ("Onde Clicar") e Roteiro Prático de Teste.
 */
export const BAILEYS_18_FEATURES_NOTES: ReleaseNoteItem[] = [
  {
    id: 'baileys-v7-01',
    category: 'features',
    title: '#01 — Fixar Link do Cardápio Digital por 30 Dias (Pin Message)',
    description: 'Fixa o link do cardápio digital, endereço ou chave PIX no topo da conversa do cliente no WhatsApp por 24h, 7 dias ou 30 dias (sendMessage pin type 1). Também fixa automaticamente todo link de cardápio enviado.',
    tag: 'NOVIDADE #01',
    badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
    guide: {
      featureNumber: 1,
      moduleGroup: 'chat-header',
      moduleLabel: 'Chat ao Vivo • Topo da Conversa & Mensagens',
      purpose: 'Manter o link do cardápio digital, chave PIX ou endereço fixado no topo do WhatsApp do cliente durante 30 dias para aumentar a recorrência de pedidos sem o cliente precisar procurar o link.',
      whereToAccess: [
        '1. Menu Lateral Esquerdo ➔ Conversas (/chat)',
        '2. Clique em qualquer conversa ativa na lista',
        '3. Olhe para a Barra Superior da Conversa (ao lado do nome do cliente) e clique no botão âmbar "📌 Cardápio 30d"',
        '4. Alternativa: Passe o mouse sobre qualquer mensagem enviada no chat e clique no ícone "📌 Fixar 30d"'
      ],
      howToTest: [
        '1. Abra uma conversa de teste no Chat ao Vivo (/chat).',
        '2. Clique no botão "📌 Cardápio 30d" no topo direito da conversa (ou envie uma mensagem com o link do cardápio).',
        '3. Verifique no celular que a mensagem apareceu fixada no topo da conversa do WhatsApp por 30 dias.'
      ],
      uiSnapshot: {
        screenTitle: 'Tela: Chat ao Vivo (/chat) ➔ Cabeçalho Superior da Conversa',
        contextElements: ['👤 Nome do Cliente', '⚡ Baileys v7', '⏪ Histórico'],
        targetButtonLabel: '📌 Cardápio 30d',
        targetButtonPosition: 'Barra superior direita da conversa aberta (botão âmbar com ícone de alfinete)',
        visualPreviewVariant: 'chat-header-pin'
      },
      quickAction: {
        label: 'Ir para o Chat ao Vivo (Ver Topo)',
        route: '/chat',
        chatAction: 'highlight-header'
      }
    }
  },
  {
    id: 'baileys-v7-02',
    category: 'features',
    title: '#02 — Enquetes Nativas Clicáveis no Typebot e no Chat (Polls)',
    description: 'Substitui menus numéricos ("Digite 1 ou 2") por enquetes clicáveis nativas do WhatsApp (sendMessage poll) tanto no Construtor de Fluxos (Typebot) com roteamento automático de voto quanto no Chat ao Vivo.',
    tag: 'NOVIDADE #02',
    badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
    guide: {
      featureNumber: 2,
      moduleGroup: 'typebot-flow',
      moduleLabel: 'Typebot (Fluxos) & Barra de Envio do Chat',
      purpose: 'Substituir menus de texto ("Digite 1 para Cardápio, 2 para Atendente") por Enquetes Clicáveis Nativas do WhatsApp e pesquisas de NPS, decifrando o voto do cliente automaticamente para seguir o fluxo do robô.',
      whereToAccess: [
        '• No Typebot: Menu Lateral ➔ Fluxos (/flows) ➔ Editar Fluxo ➔ Barra Superior de Blocos Interativos ➔ Botão "📊 Enquete (Poll)"',
        '• No Chat ao Vivo: Abra qualquer conversa (/chat) ➔ Barra Inferior de Envio (ao lado do botão de anexo/clipe) ➔ Ícone "📊 Criar Enquete Nativa"'
      ],
      howToTest: [
        '1. No Chat ao Vivo, clique no ícone "📊" na barra inferior de digitação (ou clique em "Testar Enquete Agora" abaixo).',
        '2. Digite a pergunta (ex: "Como você avalia nosso atendimento?") e adicione 2 ou mais opções.',
        '3. Clique em "Disparar Enquete" e vote pelo celular para ver o voto registrado em tempo real.'
      ],
      uiSnapshot: {
        screenTitle: 'Tela: Construtor Typebot (/flows) & Barra Inferior do Chat (/chat)',
        contextElements: ['💬 Texto', '🖼️ Imagem', '🔀 Condição'],
        targetButtonLabel: '📊 Enquete (Poll)',
        targetButtonPosition: 'Barra superior de blocos do FlowBuilder ou ícone 📊 na barra inferior do Chat',
        visualPreviewVariant: 'typebot-poll'
      },
      quickAction: {
        label: 'Abrir Criador de Enquete no Chat',
        route: '/chat',
        chatAction: 'open-poll-modal'
      }
    }
  },
  {
    id: 'baileys-v7-03',
    category: 'features',
    title: '#03 — Recado de Vídeo Redondo Instantâneo (Video Note / PTV)',
    description: 'Envie vídeos curtos no formato circular instantâneo do WhatsApp (sendMessage video + ptv: true), gerando muito maior taxa de abertura e engajamento que vídeos comuns.',
    tag: 'NOVIDADE #03',
    badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
    guide: {
      featureNumber: 3,
      moduleGroup: 'chat-composer',
      moduleLabel: 'Chat ao Vivo • Barra de Envio de Mídia',
      purpose: 'Enviar vídeos curtos no formato redondo instantâneo do WhatsApp (Video Note / PTV), que toca automaticamente na tela do cliente e transmite proximidade real no atendimento.',
      whereToAccess: [
        '1. Menu Lateral ➔ Conversas (/chat) ➔ Abra uma conversa',
        '2. Na barra inferior de digitação, clique no ícone de Clipe (Anexar Arquivo) e escolha um Vídeo',
        '3. No modal de pré-visualização do vídeo, ative o botão "🔵 Recado Redondo (PTV)" antes de enviar'
      ],
      howToTest: [
        '1. Abra uma conversa no Chat ao Vivo e clique no botão de anexar arquivo (clipe).',
        '2. Selecione qualquer vídeo curto (.mp4).',
        '3. Marque a chave "🔵 Recado Redondo (PTV)" que aparece na barra do anexo e clique em Enviar.',
        '4. Confira no WhatsApp do celular e na bolha do chat o vídeo renderizado em formato circular!'
      ],
      uiSnapshot: {
        screenTitle: 'Tela: Chat ao Vivo (/chat) ➔ Modal de Anexo de Vídeo',
        contextElements: ['📎 Anexar Vídeo', '1️⃣ Vis. Única (1x)'],
        targetButtonLabel: '🔵 Recado Redondo (PTV)',
        targetButtonPosition: 'Barra de opções ao selecionar um vídeo para envio no Chat',
        visualPreviewVariant: 'chat-ptv-video'
      },
      quickAction: {
        label: 'Ir para o Chat (Barra de Mídia)',
        route: '/chat',
        chatAction: 'highlight-composer'
      }
    }
  },
  {
    id: 'baileys-v7-04',
    category: 'features',
    title: '#04 — Álbuns de Mídia Agrupados (4 a 10 Fotos em 1 Único Balão)',
    description: 'Envie de 2 a 10 fotos/vídeos de pratos ou promoções agrupados em um único balão de álbum nativo do WhatsApp (albumMessage + albumParentKey), sem poluir a conversa do cliente.',
    tag: 'NOVIDADE #04',
    badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
    guide: {
      featureNumber: 4,
      moduleGroup: 'chat-composer',
      moduleLabel: 'Chat ao Vivo • Barra Inferior de Ferramentas',
      purpose: 'Disparar várias fotos de produtos, combos ou cardápio agrupadas em uma única grade/álbum no WhatsApp do cliente, evitando dezenas de notificações separadas.',
      whereToAccess: [
        '1. Menu Lateral ➔ Conversas (/chat) ➔ Abra uma conversa',
        '2. Na barra inferior de digitação (ao lado do clipe de anexo e enquete), clique no ícone roxo de Camadas "🖼️ Enviar Álbum de Fotos"'
      ],
      howToTest: [
        '1. Clique no botão "Abrir Modal de Álbum" abaixo (ou no ícone de camadas roxo na barra inferior do Chat).',
        '2. Selecione de 2 a 10 fotos do seu computador e digite uma legenda opcional.',
        '3. Clique em "Enviar Álbum" e veja as fotos chegarem agrupadas no WhatsApp.'
      ],
      uiSnapshot: {
        screenTitle: 'Tela: Chat ao Vivo (/chat) ➔ Barra Inferior de Envio',
        contextElements: ['📎 Anexo', '📊 Enquete', '😊 Emoji'],
        targetButtonLabel: '🖼️ Álbum Agrupado',
        targetButtonPosition: 'Barra inferior de digitação do Chat (ícone de camadas/álbum)',
        visualPreviewVariant: 'chat-album'
      },
      quickAction: {
        label: 'Abrir Modal de Álbum no Chat',
        route: '/chat',
        chatAction: 'open-album-modal'
      }
    }
  },
  {
    id: 'baileys-v7-05',
    category: 'features',
    title: '#05 — Visualização Única (ViewOnce 1x para Foto, Vídeo e Áudio)',
    description: 'Envie comprovantes, cupons exclusivos ou promoções relâmpago com flag viewOnce: true que só podem ser abertos uma única vez pelo cliente no WhatsApp.',
    tag: 'NOVIDADE #05',
    badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
    guide: {
      featureNumber: 5,
      moduleGroup: 'chat-composer',
      moduleLabel: 'Chat ao Vivo • Envio de Foto, Vídeo ou Áudio',
      purpose: 'Enviar códigos promocionais, vouchers, dados sensíveis ou fotos/áudios temporários que se autodestroem após o cliente abrir 1 vez no celular.',
      whereToAccess: [
        '1. Menu Lateral ➔ Conversas (/chat) ➔ Abra uma conversa',
        '2. Anexe qualquer Imagem ou Vídeo (ou grave um Áudio)',
        '3. No painel de envio da mídia, clique no botão "1️⃣ Vis. Única (1x)" para ativar o modo ViewOnce'
      ],
      howToTest: [
        '1. No Chat ao Vivo, clique no clipe para anexar uma imagem.',
        '2. Ative o botão "1️⃣ Vis. Única (1x)" (ele ficará destacado em esmeralda/âmbar).',
        '3. Envie a imagem e confirme no celular que ela chegou como mensagem de Visualização Única (ícone 1).'
      ],
      uiSnapshot: {
        screenTitle: 'Tela: Chat ao Vivo (/chat) ➔ Pré-visualização de Mídia',
        contextElements: ['🖼️ Foto Selecionada', '🔵 PTV Redondo'],
        targetButtonLabel: '1️⃣ Vis. Única (1x)',
        targetButtonPosition: 'Barra de opções do anexo antes de clicar em Enviar',
        visualPreviewVariant: 'chat-view-once'
      },
      quickAction: {
        label: 'Ir para o Chat (Testar Anexo 1x)',
        route: '/chat',
        chatAction: 'highlight-composer'
      }
    }
  },
  {
    id: 'baileys-v7-06',
    category: 'features',
    title: '#06 — Leitura Automática de Carrinho Enviado pelo Cliente (getOrderDetails)',
    description: 'Quando o cliente monta um carrinho no catálogo nativo do WhatsApp e envia para a loja, o sistema consulta sock.getOrderDetails(orderId, token) automaticamente e exibe todos os itens, quantidades e valor total no Chat e para a IA.',
    tag: 'NOVIDADE #06',
    badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
    guide: {
      featureNumber: 6,
      moduleGroup: 'chat-bubble',
      moduleLabel: 'Chat ao Vivo • Leitura Automática no Balão da Mensagem',
      purpose: 'Desbloquear a leitura automática dos carrinhos de compras enviados pelo cliente a partir da vitrine do WhatsApp Business, permitindo que o atendente e o Robô IA vejam exatamente quais pratos, quantidades e valores foram pedidos.',
      whereToAccess: [
        '1. 100% Automático dentro do Chat ao Vivo (/chat)!',
        '2. Quando um cliente envia um carrinho do catálogo, o balão da mensagem exibe o card "🛒 PEDIDO DO CATÁLOGO WHATSAPP" com a lista de itens e total',
        '3. Se quiser reconsultar manualmente um pedido, clique em "🔄 Ver Itens do Carrinho" dentro do balão'
      ],
      howToTest: [
        '1. Pelo seu celular, abra o perfil da loja no WhatsApp, adicione 1 ou mais itens do catálogo ao carrinho e envie.',
        '2. Veja no Chat ao Vivo (/chat) que a mensagem já chega detalhada com o nome de cada produto, quantidade, preço unitário e total.'
      ],
      uiSnapshot: {
        screenTitle: 'Tela: Chat ao Vivo (/chat) ➔ Balão de Mensagem Recebida',
        contextElements: ['🛒 Carrinho Recebido', '2x Burger Artesanal'],
        targetButtonLabel: '🛒 Itens & Total Automáticos',
        targetButtonPosition: 'Dentro do próprio balão da mensagem enviada pelo cliente no Chat',
        visualPreviewVariant: 'chat-order-cart'
      },
      quickAction: {
        label: 'Ir para o Chat ao Vivo',
        route: '/chat'
      }
    }
  },
  {
    id: 'baileys-v7-07',
    category: 'features',
    title: '#07 — Sincronizar Cardápio GastroFood com Catálogo do WhatsApp & Enviar Produto Único',
    description: 'Sincroniza automaticamente os produtos do seu cardápio GastroFood direto para a vitrine nativa do WhatsApp Business (getCatalog, productCreate, productUpdate) e permite enviar o card nativo de um produto no chat (sendProduct).',
    tag: 'NOVIDADE #07',
    badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
    guide: {
      featureNumber: 7,
      moduleGroup: 'baileys-hub-catalog',
      moduleLabel: 'Central Baileys v7 • Aba "🛍️ Catálogo & GastroFood"',
      purpose: 'Importar todos os itens, fotos e preços do seu cardápio GastroFood direto para o Catálogo oficial do WhatsApp Business do chip com 1 clique, além de enviar cards de produtos clicáveis com botão "Ver item" na conversa.',
      whereToAccess: [
        '1. No topo do Chat ao Vivo (/chat) ou na tela de Conexões (/instances), clique no botão roxo/esmeralda "⚡ Baileys v7" (ou "Central Baileys v7")',
        '2. Na janela que abrir, selecione a 1ª Aba: "🛍️ Catálogo & GastroFood"',
        '3. Clique em "🔄 Sincronizar Cardápio GastroFood Agora" para abastecer a vitrine, ou em "📤 Enviar no Chat" ao lado de qualquer produto'
      ],
      howToTest: [
        '1. Clique no botão "Abrir Aba Catálogo & GastroFood Agora" logo abaixo.',
        '2. Clique em "🔄 Sincronizar Cardápio GastroFood Agora" para enviar seus produtos do GastroFood para o WhatsApp Business.',
        '3. Na lista de produtos carregada abaixo, clique em "📤 Enviar no Chat" para disparar um card de produto nativo na conversa ativa.'
      ],
      uiSnapshot: {
        screenTitle: 'Modal: Central Baileys v7 ➔ Aba "🛍️ Catálogo & GastroFood"',
        contextElements: ['🛍️ Catálogo & GastroFood', '🏪 Perfil Business', '📤 Enviar Produto'],
        targetButtonLabel: '🔄 Sincronizar Cardápio GastroFood',
        targetButtonPosition: 'Botão principal no topo da aba "Catálogo & GastroFood" da Central Baileys v7',
        visualPreviewVariant: 'hub-catalog-gastrofood'
      },
      quickAction: {
        label: 'Abrir Aba Catálogo & GastroFood Agora',
        openBaileysHubTab: 'catalog'
      }
    }
  },
  {
    id: 'baileys-v7-08',
    category: 'features',
    title: '#08 — Editar Perfil Comercial e Foto de Capa do WhatsApp Business',
    description: 'Configure descrição da loja, endereço físico, e-mail, site oficial e foto de capa do WhatsApp Business (updateBussinesProfile, updateCoverPhoto, getBusinessProfile) direto pelo painel do ChatBoot.',
    tag: 'NOVIDADE #08',
    badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
    guide: {
      featureNumber: 8,
      moduleGroup: 'baileys-hub-business',
      moduleLabel: 'Central Baileys v7 • Aba "🏪 Perfil Business"',
      purpose: 'Gerenciar os dados comerciais do WhatsApp Business (descrição, endereço, e-mail, site/cardápio e foto de capa) remotamente pelo sistema, sem precisar pegar o celular da operação.',
      whereToAccess: [
        '1. Clique no botão "⚡ Baileys v7" no topo do Chat (/chat) ou na página de Conexões (/instances)',
        '2. Clique na 2ª Aba: "🏪 Perfil Business"',
        '3. Preencha Descrição, Endereço, E-mail, Site e URL da Capa e clique em "💾 Salvar Perfil Comercial"'
      ],
      howToTest: [
        '1. Clique no botão "Abrir Aba Perfil Business Agora" abaixo.',
        '2. Edite a Descrição ou o Site do seu negócio e clique em "💾 Salvar Perfil Comercial".',
        '3. Abra os dados da conta comercial no WhatsApp para ver as informações atualizadas instantaneamente.'
      ],
      uiSnapshot: {
        screenTitle: 'Modal: Central Baileys v7 ➔ Aba "🏪 Perfil Business"',
        contextElements: ['🛍️ Catálogo', '🏪 Perfil Business', '⚡ Atalhos & CRM'],
        targetButtonLabel: '💾 Salvar Perfil Comercial & Capa',
        targetButtonPosition: 'Aba "🏪 Perfil Business" dentro da Central Baileys v7',
        visualPreviewVariant: 'hub-business-profile'
      },
      quickAction: {
        label: 'Abrir Aba Perfil Business Agora',
        openBaileysHubTab: 'business'
      }
    }
  },
  {
    id: 'baileys-v7-09',
    category: 'features',
    title: '#09 — Sincronizar Respostas Rápidas (/) com o Aparelho WhatsApp Business',
    description: 'Sincroniza os atalhos de Respostas Rápidas (/) cadastrados no ChatBoot diretamente com as respostas rápidas nativas do aparelho celular (addOrEditQuickReply / removeQuickReply).',
    tag: 'NOVIDADE #09',
    badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
    guide: {
      featureNumber: 9,
      moduleGroup: 'baileys-hub-crm',
      moduleLabel: 'Central Baileys v7 • Aba "⚡ Atalhos & CRM"',
      purpose: 'Manter todos os atalhos "/" do ChatBoot disponíveis também no teclado nativo do aparelho WhatsApp Business caso alguém utilize o celular diretamente.',
      whereToAccess: [
        '1. Clique no botão "⚡ Baileys v7" no topo do Chat (/chat) ou em Conexões (/instances)',
        '2. Selecione a 3ª Aba: "⚡ Atalhos & CRM"',
        '3. No card "Respostas Rápidas Nativas (/)", clique em "🔄 Sincronizar Atalhos (/) com o Aparelho"'
      ],
      howToTest: [
        '1. Clique no botão "Abrir Aba Atalhos & CRM Agora" abaixo.',
        '2. Clique em "🔄 Sincronizar Atalhos (/) com o Aparelho".',
        '3. O sistema enviará todas as suas respostas prontas do banco para o aparelho conectado e exibirá o total sincronizado.'
      ],
      uiSnapshot: {
        screenTitle: 'Modal: Central Baileys v7 ➔ Aba "⚡ Atalhos & CRM"',
        contextElements: ['⚡ Atalhos & CRM', 'Respostas Prontas (/)'],
        targetButtonLabel: '🔄 Sincronizar Atalhos (/)',
        targetButtonPosition: 'Primeiro card da aba "⚡ Atalhos & CRM" na Central Baileys v7',
        visualPreviewVariant: 'hub-quick-replies'
      },
      quickAction: {
        label: 'Abrir Aba Atalhos & CRM Agora',
        openBaileysHubTab: 'shortcuts'
      }
    }
  },
  {
    id: 'baileys-v7-10',
    category: 'features',
    title: '#10 — Sincronização Bidirecional de Etiquetas do Kanban CRM com o WhatsApp',
    description: 'Espelha as etiquetas e colunas do seu Kanban CRM diretamente nas etiquetas coloridas do WhatsApp Business no celular (addLabel, addChatLabel, removeChatLabel + eventos labels.edit).',
    tag: 'NOVIDADE #10',
    badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
    guide: {
      featureNumber: 10,
      moduleGroup: 'baileys-hub-crm',
      moduleLabel: 'Central Baileys v7 • Aba "⚡ Atalhos & CRM"',
      purpose: 'Espelhar as etapas do seu funil Kanban CRM e etiquetas de atendimento nas etiquetas coloridas oficiais do WhatsApp Business para organização visual tanto no PC quanto no celular.',
      whereToAccess: [
        '1. Clique no botão "⚡ Baileys v7" no topo do Chat (/chat) ou em Conexões (/instances)',
        '2. Selecione a 3ª Aba: "⚡ Atalhos & CRM"',
        '3. No card "Etiquetas Coloridas (Kanban ➔ WhatsApp)", clique em "🏷️ Espelhar Etiquetas do CRM no Aparelho"'
      ],
      howToTest: [
        '1. Clique no botão "Abrir Aba Atalhos & CRM Agora" abaixo.',
        '2. No segundo card, clique em "🏷️ Espelhar Etiquetas do CRM no Aparelho".',
        '3. Veja a confirmação das etiquetas criadas/sincronizadas com o aparelho WhatsApp Business.'
      ],
      uiSnapshot: {
        screenTitle: 'Modal: Central Baileys v7 ➔ Aba "⚡ Atalhos & CRM"',
        contextElements: ['🏷️ Etiquetas CRM', 'Kanban Funil'],
        targetButtonLabel: '🏷️ Espelhar Etiquetas do CRM',
        targetButtonPosition: 'Segundo card da aba "⚡ Atalhos & CRM" na Central Baileys v7',
        visualPreviewVariant: 'hub-labels-crm'
      },
      quickAction: {
        label: 'Abrir Aba Atalhos & CRM Agora',
        openBaileysHubTab: 'shortcuts'
      }
    }
  },
  {
    id: 'baileys-v7-11',
    category: 'features',
    title: '#11 — Favoritar e Desfavoritar Mensagens Sincronizado com o Celular (Star)',
    description: 'Permite favoritar mensagens importantes (comprovantes PIX, endereços, pedidos) no ChatBoot sincronizando imediatamente com as "Mensagens Favoritas" do aparelho celular (sock.star).',
    tag: 'NOVIDADE #11',
    badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
    guide: {
      featureNumber: 11,
      moduleGroup: 'chat-bubble',
      moduleLabel: 'Chat ao Vivo • Menu de Ações da Mensagem',
      purpose: 'Marcar comprovantes de pagamento, observações de pedidos ou mensagens críticas com estrela (⭐) para consulta imediata no sistema e no aparelho celular.',
      whereToAccess: [
        '1. Menu Lateral ➔ Conversas (/chat) ➔ Abra uma conversa',
        '2. Passe o mouse sobre qualquer balão de mensagem (enviada ou recebida)',
        '3. Na barra flutuante de ações da mensagem, clique no ícone de Estrela "⭐ Favoritar no Aparelho"'
      ],
      howToTest: [
        '1. Abra qualquer conversa no Chat ao Vivo (/chat).',
        '2. Passe o mouse sobre uma mensagem e clique na estrela "⭐".',
        '3. A estrela ficará dourada no ChatBoot e a mensagem aparecerá em "Mensagens Favoritas" no WhatsApp do celular.'
      ],
      uiSnapshot: {
        screenTitle: 'Tela: Chat ao Vivo (/chat) ➔ Hover sobre Balão de Mensagem',
        contextElements: ['↩️ Responder', '📌 Fixar 30d', '😊 Reagir'],
        targetButtonLabel: '⭐ Favoritar Mensagem',
        targetButtonPosition: 'Barra de ações ao passar o mouse sobre qualquer mensagem no Chat',
        visualPreviewVariant: 'chat-bubble-star'
      },
      quickAction: {
        label: 'Ir para o Chat ao Vivo',
        route: '/chat'
      }
    }
  },
  {
    id: 'baileys-v7-12',
    category: 'features',
    title: '#12 — Modificar Estado do Chat no Aparelho (Arquivar, Fixar, Silenciar, Não Lida)',
    description: 'Comandos diretos no cabeçalho da conversa para Arquivar chat, Fixar conversa no topo do celular, Silenciar notificações por 8h ou Marcar como Não Lida via sock.chatModify.',
    tag: 'NOVIDADE #12',
    badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
    guide: {
      featureNumber: 12,
      moduleGroup: 'chat-header',
      moduleLabel: 'Chat ao Vivo • Barra Superior da Conversa',
      purpose: 'Controlar o estado da conversa diretamente no aparelho celular (fixar conversas VIP no topo, arquivar conversas concluídas, silenciar grupos/contatos ou marcar como não lida) sem tocar no telefone.',
      whereToAccess: [
        '1. Menu Lateral ➔ Conversas (/chat) ➔ Abra uma conversa',
        '2. No cabeçalho superior da conversa (ao lado dos botões de ação), utilize os ícones de ação rápida no aparelho:',
        '   • 📌 Fixar Conversa no Topo | 📦 Arquivar no Aparelho | 🔇 Silenciar 8h | 🔵 Marcar Não Lida'
      ],
      howToTest: [
        '1. Abra uma conversa no Chat ao Vivo (/chat).',
        '2. No topo da conversa, clique no ícone de Arquivar (📦) ou Silenciar (🔇) ou Fixar Chat.',
        '3. Veja a confirmação na tela e o estado refletido imediatamente na lista do WhatsApp do aparelho.'
      ],
      uiSnapshot: {
        screenTitle: 'Tela: Chat ao Vivo (/chat) ➔ Barra Superior da Conversa',
        contextElements: ['📌 Cardápio 30d', '⏪ Histórico'],
        targetButtonLabel: '📦 Arquivar | 🔇 Silenciar | 📌 Fixar',
        targetButtonPosition: 'Grupo de botões de controle do aparelho no cabeçalho superior do Chat',
        visualPreviewVariant: 'chat-header-modify'
      },
      quickAction: {
        label: 'Ir para o Cabeçalho do Chat',
        route: '/chat',
        chatAction: 'highlight-header'
      }
    }
  },
  {
    id: 'baileys-v7-13',
    category: 'features',
    title: '#13 — Sincronização Sob Demanda de Histórico Antigo do Aparelho (fetchMessageHistory)',
    description: 'Botão "Carregar mensagens anteriores do aparelho" para buscar conversas e mensagens antigas anteriores ao pareamento do QR Code diretamente do celular via sock.fetchMessageHistory.',
    tag: 'NOVIDADE #13',
    badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
    guide: {
      featureNumber: 13,
      moduleGroup: 'chat-header',
      moduleLabel: 'Chat ao Vivo • Topo da Rolagem & Cabeçalho',
      purpose: 'Recuperar mensagens antigas que aconteceram antes do chip ser conectado ao sistema, puxando o histórico sob demanda diretamente do aparelho celular para dentro da conversa.',
      whereToAccess: [
        '1. Menu Lateral ➔ Conversas (/chat) ➔ Abra uma conversa',
        '2. Role a conversa até o topo OU olhe para a barra superior da conversa',
        '3. Clique no botão "⏪ Histórico" (Carregar mensagens anteriores do aparelho)'
      ],
      howToTest: [
        '1. Abra uma conversa que já existia no celular antes do pareamento.',
        '2. Clique no botão "⏪ Histórico" no cabeçalho superior da conversa (ou no topo das mensagens).',
        '3. Aguarde alguns segundos enquanto o aparelho envia o lote de mensagens antigas para a tela.'
      ],
      uiSnapshot: {
        screenTitle: 'Tela: Chat ao Vivo (/chat) ➔ Topo da Conversa',
        contextElements: ['📌 Cardápio 30d', '⚡ Baileys v7'],
        targetButtonLabel: '⏪ Puxar Histórico do Aparelho',
        targetButtonPosition: 'Cabeçalho superior da conversa e botão no topo da lista de mensagens',
        visualPreviewVariant: 'chat-history-sync'
      },
      quickAction: {
        label: 'Ir para o Chat (Testar Histórico)',
        route: '/chat',
        chatAction: 'highlight-header'
      }
    }
  },
  {
    id: 'baileys-v7-14',
    category: 'features',
    title: '#14 — Consultar Bloqueio Temporário (Reachout Timelock) e Cota de Novas Conversas da Meta',
    description: 'Painel de diagnóstico oficial da Meta (fetchAccountReachoutTimelock + fetchNewChatMessageCap) que verifica se o chip possui restrição temporária para abordar novos contatos e qual a cota disponível.',
    tag: 'NOVIDADE #14',
    badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
    guide: {
      featureNumber: 14,
      moduleGroup: 'baileys-hub-security',
      moduleLabel: 'Central Baileys v7 • Aba "🛡️ Segurança & Ligações"',
      purpose: 'Prevenir banimento do chip consultando diretamente na Meta se a conta está com bloqueio temporário de abordagem (Reachout Timelock) e quantas novas conversas ainda pode iniciar com segurança.',
      whereToAccess: [
        '1. Clique no botão "⚡ Baileys v7" no topo do Chat (/chat) ou em Conexões (/instances)',
        '2. Selecione a 4ª Aba: "🛡️ Segurança & Ligações"',
        '3. Veja o painel "Saúde da Conta & Limites Anti-Bloqueio da Meta" e clique em "🔄 Atualizar Diagnóstico"'
      ],
      howToTest: [
        '1. Clique no botão "Abrir Aba Segurança & Limites Meta" abaixo.',
        '2. No primeiro card da aba, clique em "🔄 Consultar Limites na Meta".',
        '3. Veja o status real de Reachout Timelock (Liberado / Restrito) e a cota de novas conversas do chip.'
      ],
      uiSnapshot: {
        screenTitle: 'Modal: Central Baileys v7 ➔ Aba "🛡️ Segurança & Ligações"',
        contextElements: ['🛡️ Segurança & Ligações', 'Reachout Timelock', 'NewChatCap'],
        targetButtonLabel: '🔄 Consultar Limites na Meta',
        targetButtonPosition: 'Primeiro painel da aba "🛡️ Segurança & Ligações" na Central Baileys v7',
        visualPreviewVariant: 'hub-account-limits'
      },
      quickAction: {
        label: 'Abrir Aba Segurança & Limites Meta',
        openBaileysHubTab: 'security'
      }
    }
  },
  {
    id: 'baileys-v7-15',
    category: 'features',
    title: '#15 — Bloquear e Desbloquear Contatos Diretamente no WhatsApp (Blocklist Oficial)',
    description: 'Bloqueie spammers ou contatos indesejados diretamente no servidor do WhatsApp (updateBlockStatus + fetchBlocklist), tanto pelo cabeçalho do Chat quanto pela Central Baileys v7.',
    tag: 'NOVIDADE #15',
    badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
    guide: {
      featureNumber: 15,
      moduleGroup: 'chat-header',
      moduleLabel: 'Cabeçalho do Chat & Central Baileys v7 (Segurança)',
      purpose: 'Bloquear números de spam ou trotes diretamente no WhatsApp do aparelho (e não apenas ocultar no painel), além de visualizar e desbloquear qualquer número da Blocklist oficial.',
      whereToAccess: [
        '• Pelo Chat ao Vivo: Abra a conversa (/chat) ➔ Cabeçalho Superior ➔ Botão vermelho "🚫 Bloquear no WhatsApp"',
        '• Pela Central Baileys v7: Clique em "⚡ Baileys v7" ➔ Aba "🛡️ Segurança & Ligações" ➔ Seção "Lista de Bloqueados (Blocklist)"'
      ],
      howToTest: [
        '1. Abra a aba "🛡️ Segurança & Ligações" clicando no botão abaixo (ou olhe no cabeçalho de qualquer conversa no Chat).',
        '2. Veja a lista atual de números bloqueados no chip ou teste bloquear/desbloquear um número de teste.'
      ],
      uiSnapshot: {
        screenTitle: 'Tela: Cabeçalho do Chat (/chat) & Central Baileys (Segurança)',
        contextElements: ['📦 Arquivar', '🔇 Silenciar'],
        targetButtonLabel: '🚫 Bloquear no WhatsApp',
        targetButtonPosition: 'Cabeçalho superior direito da conversa ou Aba Segurança da Central Baileys',
        visualPreviewVariant: 'chat-block-contact'
      },
      quickAction: {
        label: 'Abrir Gerenciador de Bloqueios (Blocklist)',
        openBaileysHubTab: 'security'
      }
    }
  },
  {
    id: 'baileys-v7-16',
    category: 'features',
    title: '#16 — Rejeição Automática de Chamadas de Voz/Vídeo + Resposta Automática + Link de Chamada',
    description: 'Rejeita automaticamente ligações de voz/vídeo recebidas no chip do robô (sock.rejectCall) enviando um texto personalizado na hora, além de gerar links nativos de chamada (createCallLink).',
    tag: 'NOVIDADE #16',
    badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
    guide: {
      featureNumber: 16,
      moduleGroup: 'baileys-hub-security',
      moduleLabel: 'Central Baileys v7 • Aba "🛡️ Segurança & Ligações"',
      purpose: 'Impedir que ligações de clientes travem o atendimento ou fiquem tocando sem resposta, recusando a chamada em 1 segundo e enviando automaticamente uma mensagem orientando o cliente a mandar texto ou áudio.',
      whereToAccess: [
        '1. Clique no botão "⚡ Baileys v7" no topo do Chat (/chat) ou em Conexões (/instances)',
        '2. Selecione a 4ª Aba: "🛡️ Segurança & Ligações"',
        '3. Ative a chave "Rejeitar Ligações Automaticamente (rejectCall)", personalize a mensagem automática e clique em Salvar'
      ],
      howToTest: [
        '1. Clique no botão "Abrir Configuração de Chamadas Agora" abaixo.',
        '2. Ative o switch "Rejeitar Chamadas Automaticamente", escolha a mensagem de resposta e clique em "Salvar Regra de Chamadas".',
        '3. Ligue de outro celular para o número da caixa: a ligação será recusada na hora e você receberá a mensagem automática no WhatsApp!'
      ],
      uiSnapshot: {
        screenTitle: 'Modal: Central Baileys v7 ➔ Aba "🛡️ Segurança & Ligações"',
        contextElements: ['📵 Rejeitar Chamadas', '💬 Mensagem Automática', '🔗 Link de Chamada'],
        targetButtonLabel: '📵 Ativar Rejeição Automática + Salvar',
        targetButtonPosition: 'Card central da aba "🛡️ Segurança & Ligações" na Central Baileys v7',
        visualPreviewVariant: 'hub-reject-calls'
      },
      quickAction: {
        label: 'Abrir Configuração de Chamadas Agora',
        openBaileysHubTab: 'security'
      }
    }
  },
  {
    id: 'baileys-v7-17',
    category: 'features',
    title: '#17 — Atualizar Nome, Recado (Bio) e Foto de Perfil da Própria Instância',
    description: 'Altere o nome de exibição (updateProfileName), recado/status da bio (updateProfileStatus) e a foto de perfil (updateProfilePicture) do seu número WhatsApp conectado direto pelo painel.',
    tag: 'NOVIDADE #17',
    badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
    guide: {
      featureNumber: 17,
      moduleGroup: 'baileys-hub-profile',
      moduleLabel: 'Central Baileys v7 • Aba "👤 Perfil & Privacidade"',
      purpose: 'Atualizar a identidade visual do chip (Nome visível para clientes, Recado/Bio de status e Foto de Perfil/Logo da loja) diretamente pelo ChatBoot.',
      whereToAccess: [
        '1. Clique no botão "⚡ Baileys v7" no topo do Chat (/chat) ou em Conexões (/instances)',
        '2. Selecione a 5ª Aba: "👤 Perfil & Privacidade"',
        '3. No card "Identidade da Instância", preencha Nome, Recado (Bio) ou URL da Foto e clique em "💾 Atualizar Perfil no WhatsApp"'
      ],
      howToTest: [
        '1. Clique no botão "Abrir Aba Perfil & Privacidade Agora" abaixo.',
        '2. Altere o Recado (Bio) — ex: "Atendimento Online 🍔 Peça pelo link!" — e clique em "💾 Atualizar Perfil".',
        '3. Confira no WhatsApp a alteração imediata do recado/nome/foto do chip.'
      ],
      uiSnapshot: {
        screenTitle: 'Modal: Central Baileys v7 ➔ Aba "👤 Perfil & Privacidade"',
        contextElements: ['👤 Nome do Chip', '📝 Recado (Bio)', '🖼️ URL da Foto'],
        targetButtonLabel: '💾 Atualizar Perfil no WhatsApp',
        targetButtonPosition: 'Primeiro painel da aba "👤 Perfil & Privacidade" na Central Baileys v7',
        visualPreviewVariant: 'hub-instance-profile'
      },
      quickAction: {
        label: 'Abrir Aba Perfil & Privacidade Agora',
        openBaileysHubTab: 'profile'
      }
    }
  },
  {
    id: 'baileys-v7-18',
    category: 'features',
    title: '#18 — Configurações de Privacidade do Chip (Visto por Último, Online, Tique Azul e Ligações)',
    description: 'Configure quem pode ver o Visto por Último, status Online, Confirmação de Leitura (tique azul), Foto de Perfil, Grupos e Chamadas (fetchPrivacySettings / update*Privacy) direto do sistema.',
    tag: 'NOVIDADE #18',
    badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
    guide: {
      featureNumber: 18,
      moduleGroup: 'baileys-hub-profile',
      moduleLabel: 'Central Baileys v7 • Aba "👤 Perfil & Privacidade"',
      purpose: 'Controlar a privacidade operacional do chip (ocultar visto por último/online, desativar ou ativar confirmação de leitura, restringir quem pode adicionar o número em grupos) sem precisar do aparelho físico.',
      whereToAccess: [
        '1. Clique no botão "⚡ Baileys v7" no topo do Chat (/chat) ou em Conexões (/instances)',
        '2. Selecione a 5ª Aba: "👤 Perfil & Privacidade"',
        '3. No card "Privacidade Nativa do Chip", ajuste os seletores (Todos, Meus Contatos, Ninguém) e clique em "🔒 Aplicar Privacidade no Chip"'
      ],
      howToTest: [
        '1. Clique no botão "Abrir Configurações de Privacidade Agora" abaixo.',
        '2. Veja as configurações atuais carregadas diretamente do aparelho.',
        '3. Altere uma opção (ex: Visto por Último ou Quem pode adicionar aos grupos) e clique em "🔒 Aplicar Privacidade".'
      ],
      uiSnapshot: {
        screenTitle: 'Modal: Central Baileys v7 ➔ Aba "👤 Perfil & Privacidade"',
        contextElements: ['👁️ Visto por Último', '🔵 Status Online', '✓✓ Confirmação Leitura'],
        targetButtonLabel: '🔒 Aplicar Privacidade no Chip',
        targetButtonPosition: 'Segundo painel da aba "👤 Perfil & Privacidade" na Central Baileys v7',
        visualPreviewVariant: 'hub-privacy-settings'
      },
      quickAction: {
        label: 'Abrir Configurações de Privacidade Agora',
        openBaileysHubTab: 'profile'
      }
    }
  }
];

/**
 * Catálogo histórico oficial de releases reais do ChatBoot.
 * Ordenado do mais recente para o mais antigo.
 */
export const APP_RELEASES: VersionRelease[] = [
  {
    version: '9.1.7',
    date: '31/12/2026',
    summary:
      'Governança Inteligente de Expediente, Plantão Noturno, Domingos e Feriados (Suporte X-Point) & Classificador de Emergência Crítica com Chamado Agendado Automático no CRM (v9.1.7)',
    notes: [
      {
        id: 'v9-1-7-smart-support-schedule-night-shift-sundays-holidays-governance',
        category: 'features',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
        title:
          'Governança Inteligente de Expediente, Plantão Noturno, Domingos e Feriados (Suporte X-Point)',
        description:
          'Regras determinísticas de governança horária em tempo real (America/Sao_Paulo) sincronizadas com a base RAG vetorial 384-d na caixa Suporte X-Point: Segunda a Sexta das 09:00 às 17:30 com time técnico completo; das 18:00 às 21:30 plantão noturno com 1 técnico restrito exclusivamente a emergências críticas; das 21:30 às 09:00 e aos Domingos (dia inteiro) sem plantão humano, operando com autoatendimento guiado por IA + abertura automática de chamado para o 1º horário às 09:00; Feriados e Sábados das 09:00 às 20:00 com 1 técnico de plantão dedicado a emergências.',
        guide: {
          moduleGroup: 'system',
          moduleLabel: 'Chat ao Vivo (/chat) & Base de Conhecimento RAG (/knowledge) • Suporte X-Point',
          purpose:
            'Garantir transparência total de SLA e respeito estrito às janelas reais de operação da equipe Suporte X-Point (expediente comercial, plantão noturno reduzido, madrugada, sábados, domingos e feriados em America/Sao_Paulo), priorizando o técnico plantonista apenas em emergências críticas e resolvendo ou agendando demandas rotineiras automaticamente para as 09:00.',
          whereToAccess: [
            '1. Menu Lateral Esquerdo ➔ Conversas (/chat) ➔ Selecione o canal "Suporte X-Point" para acompanhar o atendimento IA por janela de horário e as notas internas agendadas',
            '2. Menu Lateral Esquerdo ➔ Base de Conhecimento (/knowledge) ➔ Filtre pela instância "Suporte X-Point" para consultar a política oficial de Expediente, Plantão Noturno, Domingos e Feriados indexada em 384-d',
            '3. Dentro de qualquer atendimento fora do expediente no Chat ao Vivo (/chat), confira o painel/histórico de Anotações CRM (contact_notes) com o chamado agendado para o 1º horário (09:00)'
          ],
          howToTest: [
            '1. Acesse Base de Conhecimento (/knowledge) ou o Chat ao Vivo (/chat) filtrando a caixa "Suporte X-Point".',
            '2. Envie uma dúvida de rotina fora do horário comercial (21:30–09:00 ou Domingo) ou durante o plantão reduzido (18:00–21:30 / Sábados e Feriados 09:00–20:00) e observe a IA orientar o autoatendimento informando com precisão a janela vigente sem prometer transferência humana indevida.',
            '3. Confira na conversa do Chat ao Vivo (/chat) a gravação automática da nota interna estruturada de chamado agendado para retorno da equipe às 09:00 do próximo dia de abertura (e, em caso de emergência crítica em janela de plantão, o acionamento imediato do técnico plantonista).'
          ],
          uiSnapshot: {
            screenTitle: 'Tela: Chat ao Vivo (/chat) & Base RAG 384-d (/knowledge) ➔ Caixa Suporte X-Point',
            contextElements: ['🕘 Seg–Sex 09:00–17:30', '🌙 Plantão 18:00–21:30', '🗓️ Sáb/Feriados 09:00–20:00', '📝 Chamado 09:00 CRM'],
            targetButtonLabel: '🛡️ Suporte X-Point (Governança de Expediente & Plantão) 👆 Clique Aqui',
            targetButtonPosition:
              'Filtro de canal "Suporte X-Point" no topo do Chat ao Vivo (/chat) + Base de Conhecimento RAG (/knowledge)',
            visualPreviewVariant: 'chat-header-modify'
          },
          quickAction: {
            label: 'Ir para o Chat ao Vivo (Suporte X-Point)',
            route: '/chat',
            chatAction: 'highlight-header'
          }
        }
      },
      {
        id: 'v9-1-7-critical-emergency-classifier-and-scheduled-crm-ticket-note',
        category: 'improvements',
        tag: 'MELHORIA',
        badgeColor: 'bg-indigo-500/20 text-indigo-300 border-indigo-500/30',
        title:
          'Classificador de Emergência Crítica & Registro Automático de Chamado Agendado no CRM',
        description:
          'Bloqueio determinístico de falsas promessas de transferência humana fora do expediente (madrugada 21:30–09:00, domingos, pós-20:00 em sábados/feriados ou solicitações não-críticas durante plantão reduzido), aliado ao classificador de emergência crítica (PDV/caixa travado, servidor fora do ar, impossibilidade total de venda/emissão fiscal) e à gravação automática e deduplicada de nota interna estruturada (contact_notes) no CRM para retorno prioritário da equipe logo às 09:00 do próximo dia de abertura.'
      }
    ]
  },
  {
    version: '9.1.6',
    date: '31/12/2026',
    summary:
      'Protocolo de Encerramento Humanizado em 2 Estágios no Suporte Técnico & Precisão do Selo de Curadoria RAG em Orientações por Texto (v9.1.6)',
    notes: [
      {
        id: 'v9-1-6-two-stage-humanized-support-closing-protocol',
        category: 'improvements',
        tag: 'MELHORIA',
        badgeColor: 'bg-indigo-500/20 text-indigo-300 border-indigo-500/30',
        title:
          'Protocolo de Encerramento Humanizado em 2 Estágios no Suporte Técnico',
        description:
          'O atendimento de Suporte Técnico agora retribui confirmações de problema resolvido e votos cordiais ("Feliz 2027", "Boas festas", "Deu tudo certo, obrigado") em uma única mensagem curta, calorosa e sem perguntas abertas, silenciando automaticamente apenas réplicas posteriores de "Ok" / "Obrigado" pós-encerramento para evitar loops de despedida.'
      },
      {
        id: 'v9-1-6-fix-rag-curation-badge-text-only-steering-precision',
        category: 'fixes',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-rose-500/20 text-rose-300 border-rose-500/30',
        title:
          'Precisão do Selo de Curadoria RAG em Orientações por Texto',
        description:
          'Corrigido o rótulo do Selo de Curadoria RAG nos cards do Copiloto (MessageBubble) para exibir "📚 Indexado em Passo a Passo na Base RAG" quando a orientação enviada em "Conversar com IA" não possui áudio anexado, reservando menções de áudio anonimizado estritamente para envios com faixa de voz real.'
      }
    ]
  },
  {
    version: '9.1.5',
    date: '31/12/2026',
    summary:
      'Estúdio Multimodal Desacoplado no Conversar com a IA (Texto + Áudio + Prints + Vídeos), Aprendizado Contínuo Passo a Passo no RAG & Reuso Inteligente de Áudios Técnicos (Score >= 85) e Selo de Curadoria WCAG AAA (v9.1.5)',
    notes: [
      {
        id: 'v9-1-5-decoupled-multimodal-studio-ai-steering-voice-prints-videos',
        category: 'features',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
        title:
          'Estúdio Multimodal Desacoplado no Conversar com a IA (Texto + Áudio + Prints + Vídeos)',
        description:
          'Nova bandeja multimodal 100% desacoplada na aba "🤖 Conversar com IA" que separa a faixa dedicada de voz gravada da grade cumulativa de mídias visuais e documentos (até 5 anexos simultâneos). Agora o técnico pode gravar um áudio explicativo, colar múltiplos prints seguidos com Ctrl+V, anexar vídeos demonstrativos (.mp4/.webm/.mov) e PDFs/planilhas na mesma instrução sem sobrescrever anexos anteriores — contando ainda com seletor de política de reuso do áudio (Curadoria IA Automática, Aprovar Áudio p/ Clientes ou Apenas Texto no RAG).',
        guide: {
          moduleGroup: 'chat-composer',
          moduleLabel: 'Chat ao Vivo (/chat) ➔ Aba "🤖 Conversar com IA" ➔ Bandeja Multimodal Desacoplada',
          purpose:
            'Permitir que técnicos e operadores combinem explicação em áudio, múltiplos prints de tela (Ctrl+V acumulativo), vídeos curtos de demonstração e documentos em um único envio ao Copiloto de IA, sem um anexo apagar o outro e mantendo controle total sobre como o áudio pode ser reaproveitado.',
          whereToAccess: [
            '1. Menu Lateral Esquerdo ➔ Conversas (/chat) ➔ Abra qualquer conversa ativa',
            '2. Acima do campo de digitação, selecione a aba roxa "🤖 Conversar com IA"',
            '3. Grave uma instrução em "🎤 Áudio IA" e, simultaneamente, cole prints com Ctrl+V ou clique em "+ Print / Foto / Vídeo" para empilhar múltiplos arquivos na bandeja',
            '4. No card da faixa de voz, ajuste se desejar a política de reuso do áudio ("Curadoria IA Automática", "Aprovar Áudio p/ Clientes" ou "Apenas Texto no RAG") antes de enviar'
          ],
          howToTest: [
            '1. Abra uma conversa no Chat ao Vivo (/chat) e ative a aba "🤖 Conversar com IA".',
            '2. Clique em "🎤 Áudio IA", grave um áudio curto e conclua — observe o player inline fixado na faixa de voz.',
            '3. Pressione Ctrl+V duas vezes com prints na área de transferência (ou clique em "+ Print / Foto / Vídeo" selecionando imagem e vídeo .mp4) e confirme que o áudio permanece intacto ao lado da grade de anexos.',
            '4. Envie a orientação combinada e confira todos os anexos renderizados no balão interno junto da resposta do Copiloto.'
          ],
          uiSnapshot: {
            screenTitle: 'Tela: Chat ao Vivo (/chat) ➔ Estúdio Multimodal "🤖 Conversar com IA"',
            contextElements: ['🎤 Áudio IA (Faixa Dedicada)', '📋 Ctrl+V Acumulativo', '🎞️ Vídeo .MP4/.MOV', '🛡️ Política de Áudio'],
            targetButtonLabel: '+ Print / Foto / Vídeo + 🎤 Áudio IA 👆 Clique Aqui',
            targetButtonPosition:
              'Rodapé do compositor roxo "Conversar com IA" (botões "+ Print / Foto / Vídeo" e "🎤 Áudio IA" operando juntos sem sobrescrita)',
            visualPreviewVariant: 'chat-album'
          },
          quickAction: {
            label: 'Abrir Estúdio Conversar com IA no Chat',
            route: '/chat',
            chatAction: 'highlight-composer'
          }
        }
      },
      {
        id: 'v9-1-5-continuous-step-by-step-rag-learning-and-smart-tech-audio-reuse',
        category: 'features',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
        title:
          'Aprendizado Contínuo Passo a Passo no RAG & Reuso Inteligente de Áudios Técnicos (Score ≥ 85)',
        description:
          'Motor de curadoria contínua que transforma automaticamente orientações técnicas, diagnósticos visuais e áudios explicativos dos técnicos em procedimentos estruturados e 100% anonimizados ("Passo 1, Passo 2, Passo 3") na base RAG da instância. Inclui avaliação automática Problema × Solução (0–100), blindagem LGPD anti-PII/vocativos internos, armazenamento permanente de áudios didáticos aprovados (Score ≥ 85) e disparo automático do áudio técnico original como PTT para futuros clientes com exatamente o mesmo problema (similaridade vetorial ≥ 0.82 + confirmação semântica LLM).',
        guide: {
          moduleGroup: 'chat-bubble',
          moduleLabel: 'Chat ao Vivo (/chat) ➔ Chave "🧠 Alimentar Base RAG" & Selo no Card do Copiloto',
          purpose:
            'Transformar cada atendimento técnico resolvido em conhecimento passo a passo permanente e permitir que a IA responda futuros chamados idênticos enviando também o áudio didático real do técnico com precisão cirúrgica e zero vazamento de dados de outros clientes.',
          whereToAccess: [
            '1. Menu Lateral Esquerdo ➔ Conversas (/chat) ➔ Selecione a aba "🤖 Conversar com IA"',
            '2. No cabeçalho do painel violeta, verifique a chave verde ativa "🧠 Alimentar Base RAG (Passo a Passo) [ON]"',
            '3. Envie uma explicação técnica (texto, print, vídeo ou áudio didático sem nomes de clientes) para o Copiloto',
            '4. No balão de resposta do Copiloto no chat, confira o Selo de Curadoria RAG com o Score (0–100) e clique em "Ver passos / Ocultar passos" para ler o Passo 1, Passo 2, Passo 3 indexado'
          ],
          howToTest: [
            '1. No modo "🤖 Conversar com IA" com "🧠 Alimentar Base RAG (Passo a Passo)" em ON, envie uma orientação técnica clara explicando como resolver uma falha.',
            '2. Confira no card de retorno do Copiloto o selo de aprendizado RAG exibindo o Score Problema × Solução, o status de aprovação/anonimização do áudio e a lista estruturada em Passo 1, Passo 2, Passo 3.',
            '3. Em um novo atendimento com o mesmo sintoma técnico (similaridade ≥ 0.82), observe a IA enviar uma ponte textual natural seguida automaticamente pelo áudio técnico aprovado.'
          ],
          uiSnapshot: {
            screenTitle: 'Tela: Chat ao Vivo (/chat) ➔ Cabeçalho Conversar com IA & Card de Resposta do Copiloto',
            contextElements: ['🤖 Conversar com IA', '✨ Invisível ao cliente', '🎯 Score Problema × Solução', 'Passo 1 • Passo 2 • Passo 3'],
            targetButtonLabel: '🧠 Alimentar Base RAG (Passo a Passo: ON) 👆 Clique Aqui',
            targetButtonPosition:
              'Topo direito do compositor "Conversar com IA" + Selo expansível de Curadoria RAG dentro do balão de resposta do Copiloto',
            visualPreviewVariant: 'chat-bubble-star'
          },
          quickAction: {
            label: 'Ir para o Chat ao Vivo (Testar Curadoria RAG)',
            route: '/chat',
            chatAction: 'highlight-composer'
          }
        }
      },
      {
        id: 'v9-1-5-non-blocking-human-whatsapp-tech-audio-rag-capture',
        category: 'improvements',
        tag: 'MELHORIA',
        badgeColor: 'bg-indigo-500/20 text-indigo-300 border-indigo-500/30',
        title:
          'Captura Não-Bloqueante de Áudios Explicativos de Técnicos Humanos Direto no WhatsApp para o RAG',
        description:
          'Áudios explicativos enviados diretamente pelos técnicos humanos aos clientes no WhatsApp agora são avaliados em background de forma 100% assíncrona e não-bloqueante após a transcrição: explicações técnicas de alto valor (Score Problema × Solução ≥ 82) são anonimizadas e convertidas em procedimentos Passo a Passo no RAG, e áudios puramente didáticos sem saudação nominal (Score de Áudio ≥ 88) também ficam elegíveis para reuso inteligente, com trava anti-loop para mensagens de bot.'
      },
      {
        id: 'v9-1-5-copilot-rag-curation-score-badge-wcag-aaa-light-dark',
        category: 'improvements',
        tag: 'MELHORIA',
        badgeColor: 'bg-indigo-500/20 text-indigo-300 border-indigo-500/30',
        title:
          'Selo de Curadoria RAG & Score no MessageBubble com Contraste WCAG AAA em Modo Claro e Modo Escuro',
        description:
          'Novo componente visual de auditoria de aprendizado no balão do Copiloto (MessageBubble.tsx) que diferencia claramente áudio aprovado para reuso em clientes, áudio interno convertido apenas em regra textual anonimizada e procedimento em texto puro, exibindo o Score Problema × Solução, prévia colapsável em linhas limpas (Passo 1 / Passo 2 / Passo 3), supressão automática de falsos-positivos em interações triviais e paleta de alto contraste WCAG AAA tanto no Tema Claro quanto no Tema Escuro.'
      }
    ]
  },
  {
    version: '9.1.4',
    date: '31/12/2026',
    summary:
      'Acesso Remoto por Grupo Exclusivo da Empresa (RustDesk + Automação em Lote), Orientação por Voz à IA com Player Inline e Upload Resiliente em 3 Camadas, Modo Escuro WCAG AAA & Suporte Técnico Inteligente (v9.1.4)',
    notes: [
      {
        id: 'v9-1-4-remote-access-company-exclusive-group-rustdesk-batch-automation',
        category: 'features',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
        title:
          'Acesso Remoto por Grupo Exclusivo da Empresa (RustDesk + Automação em Lote)',
        description:
          'Novo hub lateral nativo e multi-tenant de Acesso Remoto que isola automaticamente o inventário de computadores exclusivo da empresa logada (PDVs, Caixas, Servidores, Totens e Estações). Conta com disparo de conexão RustDesk em 1 clique (com cópia assistida ou senha autônoma), busca instantânea por nome/ID/setor/IP, filtros por subgrupo, visualização em grade ou lista compacta e Central de Automação em Lote para importar dezenas de máquinas de uma só vez via lista colada, planilha ou JSON.',
        guide: {
          moduleGroup: 'system',
          moduleLabel: 'Menu Lateral Esquerdo ➔ Acesso Remoto (Hub RustDesk Multi-Empresa)',
          purpose:
            'Centralizar e isolar com segurança todos os computadores de atendimento, caixas e terminais da empresa ativa, permitindo suporte remoto RustDesk em 1 clique e cadastro massivo automatizado sem misturar máquinas entre diferentes empresas.',
          whereToAccess: [
            '1. Menu Lateral Esquerdo ➔ Seção Atendimento ➔ Clique em "🖥️ Acesso Remoto" (com contador de PCs da empresa ativa)',
            '2. Na gaveta lateral de Acesso Remoto, filtre por subgrupo/setor ou clique diretamente em "Conectar" em qualquer computador listado',
            '3. Para cadastrar vários terminais de uma vez, clique em "Gerenciar / Adicionar" no topo do painel e acesse a aba "✨ Automação em Lote (Lista / Planilha / JSON)"'
          ],
          howToTest: [
            '1. Na barra lateral esquerda, clique em "Acesso Remoto" para abrir a gaveta exclusiva da empresa atualmente selecionada.',
            '2. Abra o modal de gerenciamento na aba "Automação em Lote (Lista / Planilha / JSON)", cole uma lista de IDs RustDesk com nomes/setores e valide a prévia inteligente antes de importar.',
            '3. Clique no botão "Conectar" em um computador cadastrado para acionar o protocolo RustDesk em 1 clique (ou copie o ID formatado instantaneamente).'
          ],
          uiSnapshot: {
            screenTitle: 'Menu Lateral Esquerdo ➔ Gaveta Nativa de Acesso Remoto (Grupo da Empresa)',
            contextElements: ['💬 Conversas', '📇 Contatos', '📅 Agenda Interna', '✨ Automação em Lote'],
            targetButtonLabel: '🖥️ Acesso Remoto (Conectar 1-Clique) 👆 Clique Aqui',
            targetButtonPosition:
              'Menu Lateral Esquerdo (abaixo de Agenda Interna) e botão azul "Conectar" / aba "Automação em Lote" na gaveta lateral',
            visualPreviewVariant: 'hub-instance-profile'
          },
          quickAction: {
            label: 'Ir para o Painel (Menu Acesso Remoto)',
            route: '/chat'
          }
        }
      },
      {
        id: 'v9-1-4-ai-voice-steering-inline-player-and-3-tier-resilient-upload',
        category: 'features',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
        title:
          'Orientação por Voz à IA com Player Inline & Upload Resiliente em 3 Camadas',
        description:
          'A aba "🤖 Conversar com IA" no Chat ao Vivo (/chat) agora permite gravar instruções por voz diretamente pelo microfone ("🎤 Áudio IA") com cronômetro ao vivo, pré-escuta em player inline antes e depois do envio e pipeline resiliente de upload em 3 camadas: gravação automática no bucket público chat_media, fallback de storage secundário e contingência imediata em base64 inline para o Copiloto processar o áudio sem travamentos mesmo sob instabilidade de rede ou storage.',
        guide: {
          moduleGroup: 'chat-composer',
          moduleLabel: 'Chat ao Vivo (/chat) ➔ Aba "🤖 Conversar com IA" ➔ Botão "🎤 Áudio IA"',
          purpose:
            'Permitir que o operador oriente o Copiloto de IA falando naturalmente por voz (informando itens esgotados, exceções comerciais ou instruções rápidas de suporte), com pré-escuta garantida e zero risco de perda do áudio no envio.',
          whereToAccess: [
            '1. Menu Lateral Esquerdo ➔ Conversas (/chat) ➔ Abra qualquer atendimento ativo',
            '2. Na barra inferior acima do campo de digitação, selecione a aba roxa "🤖 Conversar com IA"',
            '3. No canto inferior direito do painel violeta, clique no botão "🎤 Áudio IA", fale sua orientação e clique em "Concluir Áudio"'
          ],
          howToTest: [
            '1. Abra uma conversa no Chat ao Vivo (/chat) e clique na pílula "🤖 Conversar com IA" acima do compositor.',
            '2. Clique no botão "🎤 Áudio IA", grave uma orientação rápida de teste e clique em "Concluir Áudio".',
            '3. Ouça a prévia no player de áudio inline exibido no compositor, envie a instrução à IA e confira o balão interno reproduzível junto da resposta do Copiloto.'
          ],
          uiSnapshot: {
            screenTitle: 'Tela: Chat ao Vivo (/chat) ➔ Compositor "🤖 Conversar com IA"',
            contextElements: ['🟢 WhatsApp', '📝 Anotação CRM', '📎 Anexar Print/Arquivo', 'Concluir Áudio'],
            targetButtonLabel: '🤖 Conversar com IA ➔ 🎤 Áudio IA 👆 Clique Aqui',
            targetButtonPosition:
              'Seletor de modo acima da caixa de mensagem ("Conversar com IA") ➔ botão "Áudio IA" no rodapé direito do compositor',
            visualPreviewVariant: 'chat-ptv-video'
          },
          quickAction: {
            label: 'Abrir Chat ao Vivo (Conversar com IA)',
            route: '/chat',
            chatAction: 'highlight-composer'
          }
        }
      },
      {
        id: 'v9-1-4-dark-mode-wcag-aaa-contrast-ai-steering-copilot-audio',
        category: 'improvements',
        tag: 'MELHORIA',
        badgeColor: 'bg-indigo-500/20 text-indigo-300 border-indigo-500/30',
        title:
          'Contraste WCAG AAA no Modo Escuro para Conversar com a IA, Cards do Copiloto, Visão IA e Players de Áudio',
        description:
          'Refinamento visual completo de legibilidade no Tema Escuro para o compositor "Conversar com IA", balões internos de orientação, cards de resposta do Copiloto, blocos de transcrição/análise "Visão IA" e controles dos players de áudio, garantindo textos nítidos, bordas bem definidas e conforto visual prolongado.'
      },
      {
        id: 'v9-1-4-smart-support-silent-closing-ack-and-anonymized-visual-rag',
        category: 'improvements',
        tag: 'MELHORIA',
        badgeColor: 'bg-indigo-500/20 text-indigo-300 border-indigo-500/30',
        title:
          'Suporte Técnico Inteligente: Silêncio Automático em Confirmações de Encerramento & Aprendizado RAG Visual Anonimizado',
        description:
          'O motor de Suporte Técnico agora reconhece confirmações curtas de ciência após avisos conclusivos ("Ok", "Beleza", "Certo, obrigado", "👍") permanecendo em silêncio inteligente para evitar loops de despedida e manter o histórico limpo — sem jamais silenciar respostas a perguntas abertas ou novos relatos de erro —, aliado ao enriquecimento de diagnóstico visual RAG 100% anonimizado entre clientes.'
      },
      {
        id: 'v9-1-4-fix-ai-steering-media-upload-and-support-inbox-commercial-isolation',
        category: 'fixes',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-rose-500/20 text-rose-300 border-rose-500/30',
        title:
          'Correção Definitiva de Upload de Áudio/Anexos em Conversar com IA & Isolamento Anti-Fallback Comercial no Suporte',
        description:
          'Eliminada a falha de envio de áudios gravados e anexos na aba "Conversar com IA" por meio de normalização de MIME type, criação/upload resiliente em chat_media com fallback automático em base64 para o backend, além de blindagem estrita na caixa de Suporte Técnico impedindo qualquer fallback indevido de fluxos comerciais de restaurante.'
      }
    ]
  },
  {
    version: '9.1.3',
    date: '30/12/2026',
    summary:
      'Edição Completa 360º do Colaborador (5 Abas, CEP Automático, Novo Cargo Rápido, Escala 5x2, PIN & Checklists), Fluxo Guiado de Desligamento com Arquivo Histórico 360º & Exclusão Segura com Trilha Imutável de Auditoria (v9.1.3)',
    notes: [
      {
        id: 'v9-1-3-full-collaborator-360-editing-5-tabs-cep-cargo-slot-pin-checklists',
        category: 'features',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
        title:
          'Edição Completa 360º do Colaborador (5 Abas + CEP Automático, Novo Cargo Rápido, Escala 5x2, PIN & Checklists)',
        description:
          'A Ficha 360º do Colaborador (/rh/colaboradores) agora permite editar 100% da vida funcional em 5 abas organizadas: (1) Dados Pessoais, Documentos, Endereço completo com busca automática de CEP (ViaCEP) e Contato de Emergência; (2) Contrato, Cargo (com criação inline "+ Novo Cargo Rápido"), Setores/Unidades e alocação direta em Posto da Escala 5x2 (manter, vincular vaga existente, criar novo posto ou liberar vaga); (3) Salário, Benefícios (VT/VR/VA/Saúde), PIX e Dados Bancários completos; (4) Ecossistema (gerar/alterar/limpar PIN do Totem PWA, vincular Checklists Operacionais e códigos eSocial/Contabilidade/Ponto); e (5) Histórico & Auditoria individual campo a campo.',
        guide: {
          moduleGroup: 'system',
          moduleLabel: 'Menu Lateral ➔ RH & Gestão de Pessoas ➔ Colaboradores (360º) (/rh/colaboradores)',
          purpose:
            'Permitir que o gestor ou RH atualize qualquer dado cadastral, contratual, salarial, posto de escala 5x2, PIN do Totem ou checklist operacional em um único painel unificado, com preenchimento inteligente de CEP e registro automático de antes/depois.',
          whereToAccess: [
            '1. Menu Lateral Esquerdo ➔ RH & Gestão de Pessoas ➔ Colaboradores (360º) (/rh/colaboradores)',
            '2. Clique em qualquer card/linha de colaborador (ou no botão "Editar Ficha 360º" / "Novo Colaborador 360º")',
            '3. Navegue pelas 5 abas da Ficha 360º (Dados Pessoais, Contrato & Escala 5x2, Salário/PIX/Banco, Ecossistema/PIN/Checklists e Histórico) e clique em "Salvar Ficha 360º"'
          ],
          howToTest: [
            '1. Acesse Colaboradores (360º) (/rh/colaboradores) e clique em um colaborador para abrir a Ficha 360º.',
            '2. Na Aba 1, digite um CEP válido para preencher rua/bairro/cidade/UF automaticamente; na Aba 2, teste o botão "+ Novo Cargo Rápido" ou a vinculação a um Posto da Escala 5x2.',
            '3. Na Aba 4, gere ou personalize o PIN do Totem e marque os Checklists Operacionais; salve e confira a alteração registrada na Aba 5 (Histórico & Auditoria).'
          ],
          uiSnapshot: {
            screenTitle: 'Tela: Colaboradores (360º) (/rh/colaboradores) ➔ Card do Colaborador & Gaveta 5 Abas',
            contextElements: ['📜 Logs de Alterações & Exclusões', '🗂️ Desligados / Histórico', 'Novo Colaborador 360º'],
            targetButtonLabel: '✏️ Editar Ficha 360º (5 Abas) 👆 Clique Aqui',
            targetButtonPosition:
              'Botão de edição em qualquer card/linha de colaborador ou "+ Novo Colaborador 360º" no canto superior direito',
            visualPreviewVariant: 'chat-header-modify'
          },
          quickAction: {
            label: 'Abrir Colaboradores (360º)',
            route: '/rh/colaboradores'
          }
        }
      },
      {
        id: 'v9-1-3-guided-termination-auto-hide-and-historical-360-dossier',
        category: 'features',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
        title:
          'Fluxo Guiado de Desligamento, Ocultação Automática nos Filtros & Dossiê Histórico 360º Futuro',
        description:
          'Novo assistente guiado de Desligamento / Inativação que registra data, modalidade trabalhista (Sem Justa Causa, Pedido de Demissão, Acordo Art. 484-A, Término de Experiência, Justa Causa, etc.), cumprimento de aviso prévio, elegibilidade para readmissão, liberação automática da vaga na Escala 5x2, revogação imediata do PIN do Totem e bloqueio de acesso ativo. Colaboradores desligados saem automaticamente das listagens operacionais ativas e passam a viver na visão dedicada "🗂️ Desligados / Histórico", com Dossiê Histórico 360º completo (holerites passados, férias, ponto, TRCT e auditoria preservados para consulta futura) e opção de Readmissão.',
        guide: {
          moduleGroup: 'system',
          moduleLabel: 'Colaboradores (360º) (/rh/colaboradores) ➔ Botão "🗂️ Desligados / Histórico"',
          purpose:
            'Manter o quadro ativo, escalas 5x2 e alertas operacionais 100% limpos de ex-colaboradores, sem perder um único centavo ou registro histórico de holerites, férias, batidas de ponto e rescisões para consultas trabalhistas ou contábeis futuras.',
          whereToAccess: [
            '1. Para desligar: Abra Colaboradores (360º) (/rh/colaboradores) ➔ clique em "Desligar" no card ou rodapé da Ficha 360º',
            '2. Para consultar o arquivo: Na barra de filtros de Colaboradores (360º), clique no botão "🗂️ Desligados / Histórico"',
            '3. No card do ex-colaborador, clique em "Abrir Dossiê Histórico 360º" para inspecionar contrato, holerites, férias, ponto, TRCT e logs'
          ],
          howToTest: [
            '1. Em Colaboradores (360º) (/rh/colaboradores), observe que a listagem padrão exibe apenas colaboradores em operação ativa.',
            '2. Clique no botão "🗂️ Desligados / Histórico" na barra de filtros para alternar para o Arquivo Histórico de Ex-Colaboradores.',
            '3. Clique em "Dossiê Histórico 360º" em qualquer ex-colaborador (ou teste o fluxo guiado de Desligamento e posterior Readmissão em um cadastro de teste).'
          ],
          uiSnapshot: {
            screenTitle: 'Tela: Colaboradores (360º) (/rh/colaboradores) ➔ Barra de Filtros & Arquivo Histórico',
            contextElements: ['🔍 Buscar ativo', 'Todos os Setores', 'Ativos & Em Operação', 'Pendências de Cadastro'],
            targetButtonLabel: '🗂️ Desligados / Histórico 👆 Clique Aqui',
            targetButtonPosition:
              'Barra de busca e filtros de Colaboradores (360º) (pílula dedicada à direita dos filtros ativos)',
            visualPreviewVariant: 'chat-history-sync'
          },
          quickAction: {
            label: 'Ver Quadro & Arquivo Histórico',
            route: '/rh/colaboradores'
          }
        }
      },
      {
        id: 'v9-1-3-safe-double-protected-delete-and-immutable-audit-trail',
        category: 'features',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
        title:
          'Exclusão Segura com Dupla Proteção & Trilha Permanente de Auditoria (Quem Alterou ou Excluiu)',
        description:
          'Sistema de governança e proteção contra perda acidental de prontuários: quando o colaborador possui histórico trabalhista (holerites, férias, ponto ou TRCT), o modal bloqueia a exclusão destrutiva como opção primária e recomenda o Arquivamento/Desligamento Seguro; para cadastros duplicados ou de teste, exige justificativa obrigatória + digitação exata do nome para confirmar. Todas as criações, edições campo a campo (antes ➔ depois), alterações de PIN, desligamentos, readmissões e exclusões ficam gravados de forma imutável em hr_collaborator_audit_logs (com snapshot integral antes da exclusão) e acessíveis na gaveta "📜 Logs de Alterações & Exclusões".',
        guide: {
          moduleGroup: 'system',
          moduleLabel: 'Colaboradores (360º) (/rh/colaboradores) ➔ "📜 Logs de Alterações & Exclusões"',
          purpose:
            'Garantir rastreabilidade total de governança sobre quem criou, alterou salários/dados/PIN, desligou ou excluiu qualquer colaborador, com horário exato, justificativa, valores anteriores/novos e snapshot completo mesmo após exclusão definitiva.',
          whereToAccess: [
            '1. Menu Lateral Esquerdo ➔ RH & Gestão de Pessoas ➔ Colaboradores (360º) (/rh/colaboradores)',
            '2. No cabeçalho superior direito da página, clique no botão roxo "📜 Logs de Alterações & Exclusões"',
            '3. Filtre por tipo de evento (Criações, Edições, Desligamentos, Exclusões) ou busque pelo nome do colaborador ou do autor da ação'
          ],
          howToTest: [
            '1. Acesse Colaboradores (360º) (/rh/colaboradores) e clique em "📜 Logs de Alterações & Exclusões" no topo direito.',
            '2. Inspecione a linha do tempo detalhando autor (nome, e-mail e cargo), data/hora, resumo da ação e comparativo campo a campo (Antes ➔ Depois).',
            '3. Clique no ícone de lixeira ("Excluir") em um cadastro para verificar o modal de Dupla Proteção (recomendação inteligente de Desligamento + exigência de motivo e confirmação por nome).'
          ],
          uiSnapshot: {
            screenTitle: 'Tela: Colaboradores (360º) (/rh/colaboradores) ➔ Cabeçalho Superior Direito',
            contextElements: ['🔄 Atualizar', '📊 Importar da Contabilidade', '➕ Novo Colaborador 360º'],
            targetButtonLabel: '📜 Logs de Alterações & Exclusões 👆 Clique Aqui',
            targetButtonPosition:
              'Cabeçalho superior direito da tela Colaboradores (360º), ao lado de "Atualizar" e "Importar da Contabilidade"',
            visualPreviewVariant: 'hub-account-limits'
          },
          quickAction: {
            label: 'Abrir Colaboradores & Auditoria',
            route: '/rh/colaboradores'
          }
        }
      },
      {
        id: 'v9-1-3-improvements-operation-logs-ptbr-and-cross-module-terminated-toggle',
        category: 'improvements',
        tag: 'MELHORIA',
        badgeColor: 'bg-indigo-500/20 text-indigo-300 border-indigo-500/30',
        title:
          'Espelhamento Legível em pt-BR nos Logs de Operação (/settings/logs) & Filtro "Mostrar Desligados / Histórico" em Folha, Férias/TRCT e Ponto',
        description:
          'Todos os eventos de auditoria do RH (criação, edição 360º, desligamento, readmissão e exclusão definitiva) agora são espelhados em linguagem natural em Português do Brasil na central geral de Logs de Operação (/settings/logs) com badges dedicadas por ação; além disso, as telas de Folha & Contabilidade (/rh/folha), Férias, 13º & Rescisão (/rh/provisoes) e Ponto & Frequência (/rh/ponto) agora ocultam desligados por padrão e contam com o botão rápido "Mostrar Desligados / Histórico" para auditoria retroativa sob demanda.'
      }
    ]
  },
  {
    version: '9.1.2',
    date: '30/12/2026',
    summary:
      'Módulo Exclusivo RH & Gestão de Pessoas 360º, Nova Legislação 5x2 (EC 141/2026 • 42h / 8h24min), Importador da Contabilidade, Férias/13º/Rescisão (TRCT) & Hub de Ponto (v9.1.2)',
    notes: [
      {
        id: 'v9-1-2-rh-standalone-module-and-collaborators-360',
        category: 'features',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
        title:
          'Módulo Exclusivo RH & Gestão de Pessoas + Cadastro Único 360º do Colaborador',
        description:
          'Novo módulo SaaS dedicado de RH & Gestão de Pessoas na barra lateral principal (logo abaixo de Checklists Operacionais) com a Ficha Única 360º do Colaborador (/rh/colaboradores): unifica dados pessoais e documentos (CPF, PIS, CTPS Digital, CNH, ASO), contrato e cargo, salário, benefícios, chave PIX e vínculos ativos do ecossistema (PIN do Totem PWA, login do Chat e posto da escala) em uma única fonte de verdade sem duplicar cadastros.',
        guide: {
          moduleGroup: 'system',
          moduleLabel: 'Menu Lateral ➔ RH & Gestão de Pessoas ➔ Colaboradores (360º) (/rh/colaboradores)',
          purpose:
            'Centralizar toda a vida funcional, contratual, salarial e de acessos operacionais (Chat, PIN do Totem e Escala) de cada colaborador em um único prontuário 360º multi-empresa.',
          whereToAccess: [
            '1. Menu Lateral Esquerdo (logo abaixo de Checklists Operacionais) ➔ RH & Gestão de Pessoas',
            '2. Clique no submenu "Colaboradores (360º)" (/rh/colaboradores)',
            '3. Clique em qualquer card de colaborador ou em "+ Novo Colaborador 360º" para abrir a Ficha 360º em 4 abas'
          ],
          howToTest: [
            '1. Na barra lateral esquerda, localize o novo menu "RH & Gestão de Pessoas" abaixo de Checklists Operacionais e clique em "Colaboradores (360º)".',
            '2. Confira os selos integrados em cada colaborador (acesso ao Chat, PIN do Totem, posto na Escala e Checklists do cargo).',
            '3. Clique em um colaborador para abrir a Ficha 360º lateral e navegue pelas 4 abas: Dados Pessoais & Docs, Contrato & Admissão, Salário/Benefícios/PIX e Ecossistema/DP.'
          ],
          uiSnapshot: {
            screenTitle: 'Menu Lateral Principal ➔ RH & Gestão de Pessoas ➔ Colaboradores (360º) (/rh/colaboradores)',
            contextElements: ['📋 Checklists Operacionais', '👥 RH & Gestão de Pessoas', '📅 Quadro & Escala 5x2', '💰 Folha & Contabilidade'],
            targetButtonLabel: '👤 Colaboradores (360º) 👆 Clique Aqui',
            targetButtonPosition:
              'Menu próprio "RH & Gestão de Pessoas" na barra lateral esquerda (logo abaixo de Checklists Operacionais) ➔ 1º item',
            visualPreviewVariant: 'chat-header-modify'
          },
          quickAction: {
            label: 'Abrir Colaboradores (360º)',
            route: '/rh/colaboradores'
          }
        }
      },
      {
        id: 'v9-1-2-ec141-2026-42h-5x2-sunday-closed-and-establishment-wizard',
        category: 'features',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
        title:
          'Nova Legislação 5x2 (EC 141/2026 • 42h / 8h24min/dia), Domingo Fechado & Parametrização Obrigatória da Empresa',
        description:
          'Motor trabalhista atualizado para a Nova Lei 5x2 (EC 141/2026 • 42h semanais, 8h24min normais/dia, divisor 210, sem redução salarial, com opção de legado 44h/220) aliado ao Assistente de Parametrização do Estabelecimento (/rh/escala e /rh/configuracoes): respeita dias em que a casa não abre (ex: Domingo Fechado = DSR Fixo Coletivo automático para toda a equipe) e distribui apenas a 2ª folga variável entre Segunda e Sábado com cobertura cruzada.',
        guide: {
          moduleGroup: 'system',
          moduleLabel: 'Menu Lateral ➔ RH & Gestão de Pessoas ➔ Quadro & Escala 5x2 (/rh/escala)',
          purpose:
            'Garantir que nenhum cálculo de jornada normal, hora extra, adicional noturno ou escala mensal seja gerado no escuro, parametrizando os dias reais de abertura/fechamento da empresa e aplicando a jornada legal de 42h semanais (8h24min/dia • divisor 210).',
          whereToAccess: [
            '1. Menu Lateral Esquerdo (abaixo de Checklists Operacionais) ➔ RH & Gestão de Pessoas',
            '2. Clique em "Quadro & Escala 5x2" (/rh/escala) ou em "Parametrização do RH" (/rh/configuracoes)',
            '3. Revise o Assistente de Parametrização do Estabelecimento (Dias Fechados, Turnos e Base Legal 42h) e acesse a Aba 3 para simular a Escala 5x2'
          ],
          howToTest: [
            '1. Acesse RH & Gestão de Pessoas ➔ "Quadro & Escala 5x2" (/rh/escala) e confira o Assistente de Parametrização com Domingo marcado como Fechado (DSR Fixo Coletivo) e base EC 141/2026 (42h/sem • 8h24m/dia • Div. 210).',
            '2. Na Aba 1 (Quadro Operacional), observe a separação exata entre as 8h24m normais e as horas extras diárias + adicional noturno (22h–05h).',
            '3. Na Aba 3 (Escala Mensal 5x2), clique em "Simular Sugestão 5x2 Equilibrada" e confirme que todos os domingos ficam travados como DSR Fixo (Casa Fechada) e apenas 1 folga móvel gira de Seg a Sáb.'
          ],
          uiSnapshot: {
            screenTitle: 'Menu Lateral Principal ➔ RH & Gestão de Pessoas ➔ Quadro & Escala 5x2 (/rh/escala)',
            contextElements: ['📋 Checklists Operacionais', '👥 RH & Gestão de Pessoas', '👤 Colaboradores (360º)', '⚙️ Parametrização do RH'],
            targetButtonLabel: '📅 Quadro & Escala 5x2 (42h) 👆 Clique Aqui',
            targetButtonPosition:
              'Menu "RH & Gestão de Pessoas" logo abaixo de Checklists Operacionais ➔ 2º item (Quadro & Escala 5x2)',
            visualPreviewVariant: 'chat-header-pin'
          },
          quickAction: {
            label: 'Abrir Quadro & Escala 5x2 (42h)',
            route: '/rh/escala'
          }
        }
      },
      {
        id: 'v9-1-2-payroll-42h-and-accounting-import-center',
        category: 'features',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
        title:
          'Folha Salarial 42h & Central de Importação da Contabilidade (XLSX, CSV, PDF)',
        description:
          'Painel completo de Folha Salarial & Contabilidade (/rh/folha) com cálculo no divisor 210 (42h), tabela progressiva oficial de INSS e IRRF, FGTS 8%, horas extras 50%/100% + reflexo de DSR, adicional noturno (+20% com fator de hora reduzida 52m30s) e Central de Importação Inteligente (XLSX, CSV e texto/PDF de holerites e resumos do contador) com conciliação automática por CPF/PIS/Matrícula/Nome e auditoria linha a linha entre Calculado pelo Sistema vs. Folha da Contabilidade.',
        guide: {
          moduleGroup: 'system',
          moduleLabel: 'Menu Lateral ➔ RH & Gestão de Pessoas ➔ Folha & Contabilidade (/rh/folha)',
          purpose:
            'Auditar a folha salarial mensal com precisão trabalhista na lei de 42h (divisor 210) e importar planilhas ou relatórios enviados pela contabilidade para apontar divergências de horas extras, descontos, INSS e FGTS antes do pagamento.',
          whereToAccess: [
            '1. Menu Lateral Esquerdo (abaixo de Checklists Operacionais) ➔ RH & Gestão de Pessoas',
            '2. Clique em "Folha & Contabilidade" (/rh/folha)',
            '3. Consulte a Prévia da Competência 42h ou clique na aba/botão "Importar da Contabilidade (XLSX / CSV / PDF)"'
          ],
          howToTest: [
            '1. Acesse RH & Gestão de Pessoas ➔ "Folha & Contabilidade" (/rh/folha).',
            '2. Inspecione os cards executivos de Proventos, Horas Extras + DSR, Adicional Noturno, Descontos Legais (INSS/IRRF/VT), FGTS e Líquido a Pagar.',
            '3. Teste a Central de Importação enviando uma planilha XLSX/CSV ou colando o resumo da contabilidade para visualizar o vínculo por colaborador e o comparativo Calculado vs. Contabilidade.'
          ],
          uiSnapshot: {
            screenTitle: 'Menu Lateral Principal ➔ RH & Gestão de Pessoas ➔ Folha & Contabilidade (/rh/folha)',
            contextElements: ['📋 Checklists Operacionais', '👥 RH & Gestão de Pessoas', '📅 Quadro & Escala 5x2', '🏖️ Férias, 13º & Rescisão'],
            targetButtonLabel: '💰 Folha & Contabilidade 👆 Clique Aqui',
            targetButtonPosition:
              'Menu "RH & Gestão de Pessoas" logo abaixo de Checklists Operacionais ➔ 3º item (Folha & Contabilidade)',
            visualPreviewVariant: 'chat-order-cart'
          },
          quickAction: {
            label: 'Abrir Folha & Contabilidade',
            route: '/rh/folha'
          }
        }
      },
      {
        id: 'v9-1-2-clt-vacations-13th-salary-and-trct-simulator',
        category: 'features',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
        title:
          'Gestão de Férias CLT, 13º Salário & Simulador Completo de Rescisão (TRCT)',
        description:
          'Central de Provisões Trabalhistas & Desligamentos (/rh/provisoes) com controle de períodos aquisitivos e concessivos de Férias CLT (alerta preventivo de férias em dobro, fracionamento legal em até 3 períodos art. 134 §1º e abono pecuniário de 1/3), provisão de 13º Salário (1ª e 2ª parcelas com reflexos variáveis) e Simulador Completo de Rescisão Contratual (TRCT) para Demissão sem Justa Causa, Pedido de Demissão, Acordo Art. 484-A (20% multa FGTS), Término de Experiência e Justa Causa.',
        guide: {
          moduleGroup: 'system',
          moduleLabel: 'Menu Lateral ➔ RH & Gestão de Pessoas ➔ Férias, 13º & Rescisão (/rh/provisoes)',
          purpose:
            'Prevenir passivos de férias vencidas, provisionar o caixa anual de 13º salário + encargos e simular em segundos o custo exato de qualquer rescisão contratual (inclusive Aviso Prévio Proporcional Lei 12.506/2011 e Multa FGTS 40%/20%).',
          whereToAccess: [
            '1. Menu Lateral Esquerdo (abaixo de Checklists Operacionais) ➔ RH & Gestão de Pessoas',
            '2. Clique em "Férias, 13º & Rescisão" (/rh/provisoes)',
            '3. Alterne entre os painéis de Férias CLT, Provisão de 13º Salário e Simulador Completo de Rescisão (TRCT)'
          ],
          howToTest: [
            '1. Acesse RH & Gestão de Pessoas ➔ "Férias, 13º & Rescisão" (/rh/provisoes).',
            '2. Verifique o mapa de períodos aquisitivos/concessivos de Férias e a projeção de 1ª e 2ª parcelas do 13º Salário da equipe.',
            '3. No Simulador TRCT, selecione um colaborador e o motivo (ex: Sem Justa Causa ou Acordo Art. 484-A) para ver todas as verbas rescisórias detalhadas em memória antes de salvar.'
          ],
          uiSnapshot: {
            screenTitle: 'Menu Lateral Principal ➔ RH & Gestão de Pessoas ➔ Férias, 13º & Rescisão (/rh/provisoes)',
            contextElements: ['📋 Checklists Operacionais', '👥 RH & Gestão de Pessoas', '💰 Folha & Contabilidade', '⏱️ Ponto & Frequência'],
            targetButtonLabel: '🏖️ Férias, 13º & Rescisão (TRCT) 👆 Clique Aqui',
            targetButtonPosition:
              'Menu "RH & Gestão de Pessoas" logo abaixo de Checklists Operacionais ➔ 4º item (Férias, 13º & Rescisão)',
            visualPreviewVariant: 'chat-history-sync'
          },
          quickAction: {
            label: 'Abrir Férias, 13º & Simulador TRCT',
            route: '/rh/provisoes'
          }
        }
      },
      {
        id: 'v9-1-2-timeclock-absences-certificates-and-api-hub',
        category: 'features',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
        title:
          'Ponto & Frequência: Faltas, Atestados & Hub API de Ponto em Tempo Real',
        description:
          'Módulo de Ponto, Frequência & Ocorrências (/rh/ponto) para lançamento estruturado de faltas injustificadas (com impacto direto no desconto do dia, perda do DSR da semana e redução proporcional de férias art. 130 CLT), atestados médicos (CID opcional e anexo), atrasos, banco de horas e Hub de Integração de Ponto Eletrônico preparado para REP-P / Portaria 671 (AFD/AFDT) e APIs/Webhooks em tempo real (Tangerino/Sólides, Pontomais, Kairos, Control iD e Secullum).',
        guide: {
          moduleGroup: 'system',
          moduleLabel: 'Menu Lateral ➔ RH & Gestão de Pessoas ➔ Ponto & Frequência (/rh/ponto)',
          purpose:
            'Controlar assiduidade, faltas, atestados médicos e banco de horas conectados à folha salarial 42h, deixando o ecossistema pronto para recepção automática de batidas via API/Webhook ou arquivo AFD.',
          whereToAccess: [
            '1. Menu Lateral Esquerdo (abaixo de Checklists Operacionais) ➔ RH & Gestão de Pessoas',
            '2. Clique em "Ponto & Frequência" (/rh/ponto)',
            '3. Registre ocorrências (Falta, Atestado, Atraso, Banco de Horas) ou acesse a aba "Hub API & Relógio de Ponto (REP-P)"'
          ],
          howToTest: [
            '1. Acesse RH & Gestão de Pessoas ➔ "Ponto & Frequência" (/rh/ponto).',
            '2. Confira o painel de ocorrências e simule/registre um evento de frequência ou atestado com cálculo automático de reflexos.',
            '3. Abra a seção Hub API de Ponto em Tempo Real para visualizar os conectores homologados (Portaria 671 / AFD, Pontomais, Tangerino, Control iD, Secullum e Webhook).'
          ],
          uiSnapshot: {
            screenTitle: 'Menu Lateral Principal ➔ RH & Gestão de Pessoas ➔ Ponto & Frequência (/rh/ponto)',
            contextElements: ['📋 Checklists Operacionais', '👥 RH & Gestão de Pessoas', '🏖️ Férias, 13º & Rescisão', '⚙️ Parametrização do RH'],
            targetButtonLabel: '⏱️ Ponto & Frequência 👆 Clique Aqui',
            targetButtonPosition:
              'Menu "RH & Gestão de Pessoas" logo abaixo de Checklists Operacionais ➔ 5º item (Ponto & Frequência)',
            visualPreviewVariant: 'chat-bubble-star'
          },
          quickAction: {
            label: 'Abrir Ponto & Frequência',
            route: '/rh/ponto'
          }
        }
      },
      {
        id: 'v9-1-2-improvements-sidebar-separation-apps-removal-nightshift-oj410',
        category: 'improvements',
        tag: 'MELHORIA',
        badgeColor: 'bg-indigo-500/20 text-indigo-300 border-indigo-500/30',
        title:
          'Separação Definitiva do Menu RH, Remoção do Menu Legado Apps, Adicional Noturno Automático (52m30s) & Validação OJ 410 TST',
        description:
          'Desacopla definitivamente o RH de dentro de Checklists Operacionais para seu próprio menu principal "RH & Gestão de Pessoas" logo abaixo na sidebar (mantendo redirecionamento transparente de /checklist/rh e /checklist/escala), remove o menu legado "Apps" para limpeza visual da navegação, adiciona cálculo automático de Adicional Noturno urbano (22h–05h com hora noturna reduzida de 52m30s e acréscimo mínimo de +20%) e audita alertas trabalhistas da OJ 410 do TST (>6 dias consecutivos sem DSR).'
      }
    ]
  },
  {
    version: '9.1.1',
    date: '30/12/2026',
    summary:
      'Planejamento RH Multi-Empresa, Quadro Operacional com Separação CLT vs. Horas Extras Diárias, Mapa Mental de Vagas Urgentes & Planejador Mensal de Escala 5x2 com Cobertura de Folgas (v9.1.1)',
    notes: [
      {
        id: 'v9-1-1-hr-workforce-roster-clt-vs-daily-overtime',
        category: 'features',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
        title:
          'Planejamento RH, Quadro Operacional & Cálculo CLT vs. Horas Extras Diárias',
        description:
          'Novo hub SaaS multi-empresa de Gestão de Quadro Operacional (/checklist/rh) que mapeia todos os postos contratados e vagas em aberto por setor, separando automaticamente a jornada normal legal CLT 5x2 (8h48/dia • 44h/sem) do turno operacional praticado (ex: 11:00–23:00 ou 07:00–18:00), projetando horas extras diárias/mensais, salários-base, encargos e preservando PINs do Totem e acessos de atendimento no Chat.',
        guide: {
          moduleGroup: 'system',
          moduleLabel: 'Checklists Operacionais ➔ RH, Quadro & Escala 5x2 (/checklist/rh)',
          purpose:
            'Dar visibilidade financeira e trabalhista exata sobre o quadro real versus o quadro meta da operação, separando horas normais CLT de horas extras diárias praticadas sem perder PINs do Totem nem logins existentes.',
          whereToAccess: [
            '1. Menu Lateral Esquerdo ➔ Checklists Operacionais',
            '2. Clique em "RH, Quadro & Escala 5x2" (/checklist/rh)',
            '3. Acesse a Aba "1. Quadro, Jornadas & Salários" para visualizar postos contratados, vagas, PINs, salários e projeção de horas extras'
          ],
          howToTest: [
            '1. No menu lateral esquerdo, expanda "Checklists Operacionais" e clique em "RH, Quadro & Escala 5x2".',
            '2. Na aba "1. Quadro, Jornadas & Salários", confira os cards superiores de Contratados vs. Meta, Folha Base e Projeção de Horas Extras.',
            '3. Inspecione qualquer posto da lista (ou clique em "+ Novo Posto / Vaga") para ver o comparativo automático entre a jornada legal CLT (8h48/dia) e o horário praticado, além da revelação segura do PIN do Totem.'
          ],
          uiSnapshot: {
            screenTitle: 'Menu Lateral ➔ Checklists Operacionais ➔ RH, Quadro & Escala 5x2 (/checklist/rh)',
            contextElements: ['📊 Dashboard Geral', '📜 Modelos & Rotinas', '1. Quadro, Jornadas & Salários', '📱 Totem Cozinha (PWA)'],
            targetButtonLabel: '📅 RH, Quadro & Escala 5x2 👆 Clique Aqui',
            targetButtonPosition:
              'Submenu de Checklists Operacionais na barra lateral esquerda (abaixo de Modelos & Rotinas) e Aba 1 do painel',
            visualPreviewVariant: 'hub-account-limits'
          },
          quickAction: {
            label: 'Abrir Quadro Operacional & RH',
            route: '/checklist/rh'
          }
        }
      },
      {
        id: 'v9-1-1-hr-mindmap-urgent-vacancies-and-saas-simulator',
        category: 'features',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
        title:
          'Mapa Mental Operacional, Vagas Urgentes em Aberto & Simulador SaaS de Equipe',
        description:
          'Diagnóstico visual por setor (ex: Salão, Bar, Cozinha) que cruza o horário de funcionamento da casa com a capacidade real em regime 5x2, alerta janelas descobertas, destaca vagas urgentes em aberto já vinculadas aos checklists operacionais do cargo e oferece um Simulador SaaS interativo para dimensionar a equipe ideal antes de contratar.',
        guide: {
          moduleGroup: 'system',
          moduleLabel: 'RH, Quadro & Escala 5x2 ➔ Aba 2: Mapa Mental & Contratações (/checklist/rh?tab=mapa)',
          purpose:
            'Identificar gargalos de cobertura por setor e janelas de horário descobertas na transição para escala 5x2, permitindo abrir e preencher vagas urgentes já conectadas às rotinas operacionais de cada função.',
          whereToAccess: [
            '1. Menu Lateral Esquerdo ➔ Checklists Operacionais ➔ RH, Quadro & Escala 5x2',
            '2. Na barra de abas superior do painel, clique em "2. Mapa Mental & Contratações" (/checklist/rh?tab=mapa)',
            '3. Explore a árvore visual por setor, os cards de Vagas Urgentes em Aberto e o Simulador SaaS de Dimensionamento'
          ],
          howToTest: [
            '1. Acesse RH, Quadro & Escala 5x2 e clique na aba "2. Mapa Mental & Contratações".',
            '2. Verifique o diagnóstico de sustentabilidade 5x2 de cada setor (Salão, Bar, Cozinha) e os alertas de janelas sem cobertura.',
            '3. Confira as vagas urgentes em aberto com a contagem de tarefas/checklists vinculados ao cargo e teste o botão "Efetivar Contratação" ou o Simulador SaaS.'
          ],
          uiSnapshot: {
            screenTitle: 'Tela: RH, Quadro & Escala 5x2 (/checklist/rh?tab=mapa) ➔ Barra de Abas',
            contextElements: ['📅 RH, Quadro & Escala 5x2', '1. Quadro, Jornadas & Salários', '3. Estrutura & Escala Mensal 5x2'],
            targetButtonLabel: '2. Mapa Mental & Contratações 👆 Clique Aqui',
            targetButtonPosition:
              'Segunda aba no topo do painel RH, Quadro & Escala 5x2 (com contador de Vagas em Aberto)',
            visualPreviewVariant: 'hub-labels-crm'
          },
          quickAction: {
            label: 'Abrir Mapa Mental & Vagas',
            route: '/checklist/rh?tab=mapa'
          }
        }
      },
      {
        id: 'v9-1-1-hr-monthly-5x2-schedule-planner-and-offday-relief',
        category: 'features',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
        title:
          'Estrutura & Planejador Mensal de Escala 5x2 com Cobertura de Folgas (Quem Cobre Quem)',
        description:
          'Matriz mensal destravada por competência (ano/mês) para distribuição de dias trabalhados e 2 folgas semanais na escala 5x2: permite simular sugestões automáticas equilibradas em memória sem gravar no banco até o gestor salvar, audita alertas de dias seguidos acima do limite legal e sugere candidatos do mesmo setor para cobrir cada folga ("Quem compensa / cobre esta folga?").',
        guide: {
          moduleGroup: 'system',
          moduleLabel: 'RH, Quadro & Escala 5x2 ➔ Aba 3: Estrutura & Escala Mensal 5x2 (/checklist/rh?tab=escala)',
          purpose:
            'Planejar e simular a escala mensal 5x2 com visão diária de cobertura por setor e definição explícita de quem cobre a folga de cada colaborador, mantendo a estrutura limpa e destravada até a aprovação oficial.',
          whereToAccess: [
            '1. Menu Lateral Esquerdo ➔ Checklists Operacionais ➔ RH, Quadro & Escala 5x2',
            '2. Na barra de abas superior do painel, clique em "3. Estrutura & Escala Mensal 5x2" (/checklist/rh?tab=escala)',
            '3. Clique em "Simular Sugestão 5x2" ou clique em qualquer célula dia × colaborador para definir Folga/Trabalho e quem cobre a folga'
          ],
          howToTest: [
            '1. Abra a aba "3. Estrutura & Escala Mensal 5x2" (/checklist/rh?tab=escala) e confirme que o mês inicia como Estrutura Limpa (Não Travada).',
            '2. Clique em "Simular Sugestão 5x2" para gerar uma distribuição automática em memória.',
            '3. Clique em um dia de folga de qualquer colaborador para abrir o inspetor lateral e selecionar o colega sugerido em "Quem compensa / cobre esta folga?".'
          ],
          uiSnapshot: {
            screenTitle: 'Tela: RH, Quadro & Escala 5x2 (/checklist/rh?tab=escala) ➔ Matriz Mensal 5x2',
            contextElements: ['📅 RH, Quadro & Escala 5x2', '1. Quadro, Jornadas & Salários', '2. Mapa Mental & Contratações', '✨ Simular Sugestão 5x2'],
            targetButtonLabel: '3. Estrutura & Escala Mensal 5x2 👆 Clique Aqui',
            targetButtonPosition:
              'Terceira aba no topo do painel RH, Quadro & Escala 5x2 (ao lado de Mapa Mental & Contratações)',
            visualPreviewVariant: 'hub-business-profile'
          },
          quickAction: {
            label: 'Abrir Escala Mensal 5x2',
            route: '/checklist/rh?tab=escala'
          }
        }
      },
      {
        id: 'v9-1-1-improvement-cargo-checklists-regimes-and-one-click-import',
        category: 'improvements',
        tag: 'MELHORIA',
        badgeColor: 'bg-indigo-500/20 text-indigo-300 border-indigo-500/30',
        title:
          'Vínculo de Checklists por Cargo em Vagas Abertas, Regimes 5x2/6x1/12x36 Unificados & Importação em 1 Clique',
        description:
          'Permite vincular rotinas diretamente a cargos (`cargo_ids`) no Construtor de Rotinas (/checklist/builder) para que novas contratações herdem automaticamente suas tarefas ao assumir a vaga, unifica o motor de cálculo de regimes 5x2, 6x1 e 12x36 em Configurações de Checklists (/checklist/settings) e adiciona importação em 1 clique de colaboradores existentes preservando integralmente PINs do Totem e acessos do Chat.'
      }
    ]
  },
  {
    version: '9.1.0',
    date: '29/12/2026',
    summary:
      'Normalização Automática de Horários 12h → 24h da Maquininha Rede (02:45 → 14:45 em Todos os Cards e Relatórios) & Soma Explícita no Topo dos Cards de Pagamento Dividido / Agrupado (v9.1.0)',
    notes: [
      {
        id: 'v9-1-0-rede-12h-to-24h-normalization-and-split-sum-header',
        category: 'features',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
        title:
          'Normalização Automática de Horários 12h → 24h da Rede & Soma Explícita no Topo de Pagamentos Divididos',
        description:
          'Converte automaticamente os horários exportados pelo portal da Rede em relógio de 12 horas (ex: 02:45:00 da tarde exportado sem PM) para o padrão 24h (14:45:00) alinhado ao PDV, e exibe no topo de toda sugestão de pagamento dividido (1:N) ou agrupado (N:1) a fórmula completa e a soma exata dos valores (ex: Soma (2 valores): R$ 158,00 + R$ 97,75 = R$ 255,75 ✓ Bate 100%).',
        guide: {
          moduleGroup: 'system',
          moduleLabel: 'Conferência de Caixa (/conferencia-caixa) • Aba Sugestões & Relatórios Rede',
          purpose:
            'Eliminar a impressão falsa de vendas de madrugada em relatórios CSV da Rede exportados no formato 12h e permitir validar instantaneamente no topo do card a soma de 2 ou mais entradas sem precisar somar de cabeça.',
          whereToAccess: [
            '1. Menu Lateral Esquerdo ➔ Conferência Caixa (/conferencia-caixa)',
            '2. Abra uma conferência com relatórios da Rede e acesse a aba "Sugestões" (ou clique em uma linha do Espelho)',
            '3. Veja no topo dos cards "Pagamento Dividido (1:N)" / "Agrupado (N:1)" o selo "Soma (N valores): ... = R$ Total" e os horários normalizados em 24h'
          ],
          howToTest: [
            '1. Acesse Conferência Caixa (/conferencia-caixa) na conferência de 27/12/2026.',
            '2. Abra a aba "Sugestões" e localize o card "Pagamento Dividido (1:N)" (ex: Mesa 226 — R$ 255,75).',
            '3. Confira no topo do card a pílula "Soma (2 valores): R$ 158,00 + R$ 97,75 = R$ 255,75 ✓ Bate 100%" e veja os horários da Rede exibidos em 24h (14:45:00 e 14:45:30 ao lado do PDV 14:42:40).'
          ],
          uiSnapshot: {
            screenTitle: 'Tela: Conferência de Caixa (/conferencia-caixa) ➔ Aba Sugestões (Card 1:N / N:1)',
            contextElements: ['✨ PAGAMENTO DIVIDIDO (1:N)', 'PDV: R$ 255,75 (14:42:40)', 'Rede 14:45:00 + 14:45:30'],
            targetButtonLabel: 'Soma (2 valores): R$ 158,00 + R$ 97,75 = R$ 255,75 👆 Clique Aqui',
            targetButtonPosition:
              'Topo do card de sugestão dividida/agrupada (ao lado do selo Pagamento Dividido 1:N) e cabeçalho do bloco Banco/Maquininha',
            visualPreviewVariant: 'hub-account-limits'
          },
          quickAction: {
            label: 'Abrir Conferência de Caixa',
            route: '/conferencia-caixa'
          }
        }
      },
      {
        id: 'v9-1-0-improvement-raw-report-viewer-rede-24h-and-voucher-heal',
        category: 'improvements',
        tag: 'MELHORIA',
        badgeColor: 'bg-indigo-500/20 text-indigo-300 border-indigo-500/30',
        title:
          'Visualizador de Relatório Real Rede em 24h (com Referência Original 12h) e Auto-Cura de Bandeiras Voucher',
        description:
          'Exibe o horário 24h normalizado também ao clicar em "Relatório" para inspecionar o CSV da Rede (mantendo a anotação discreta "CSV 12h: 02:45:00" para auditoria fiel ao arquivo) e corrige automaticamente bandeiras Ticket/Alelo/Pluxee/VR salvas em sessões anteriores para VOUCHER.'
      }
    ]
  },
  {
    version: '9.0.9',
    date: '29/12/2026',
    summary:
      'Conferência de Caixa SaaS Multi-Empresa: Checklist Adaptativo (Sem C6/OFX/Caixa Cego Obrigatórios), Foco Conciliar Vendas vs Caixa Completo, Auto-Match PIX Maquininha × Cartão PDV, Splits 12h Rede (Múltiplos Terminais) e Ponte Unificada de Diferenças (v9.0.9)',
    notes: [
      {
        id: 'v9-0-9-saas-sales-reconciliation-focus-and-adaptive-checklist',
        category: 'features',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
        title:
          'Modo SaaS "Conciliar Vendas" vs "Caixa Completo" + Checklist Adaptativo por Empresa',
        description:
          'Adapta automaticamente a Conferência de Caixa ao perfil operacional de cada cliente SaaS: empresas que operam apenas com Rede (sem C6 Bank/C6 Pay/OFX) e sem relatório de Caixa Cego (.txt) atingem 100% no Checklist sem cobranças indevidas, e caixas sem sangria/contagem física abrem automaticamente no foco "💳 Conciliar Vendas" sem misturar vendas em dinheiro da gaveta na diferença das vendas digitais.',
        guide: {
          moduleGroup: 'system',
          moduleLabel: 'Conferência de Caixa (/conferencia-caixa) • Cabeçalho & Checklist SaaS',
          purpose:
            'Permitir que empresas focadas na conciliação de vendas de maquininhas (ex: múltiplos terminais Rede) enxerguem imediatamente a diferença real das vendas digitais sem falsos alertas de C6 Pay, OFX, Caixa Cego ou falta artificial de gaveta física não contada.',
          whereToAccess: [
            '1. Menu Lateral Esquerdo ➔ Conferência Caixa (/conferencia-caixa)',
            '2. Abra ou crie uma conferência do dia',
            '3. No Cabeçalho Superior (ao lado de "Resumido | Detalhado"), alterne entre "💳 Conciliar Vendas" e "💵 Caixa Completo"'
          ],
          howToTest: [
            '1. Acesse Conferência Caixa (/conferencia-caixa) em uma empresa que utiliza apenas maquininhas Rede e relatórios DataDivas sem Caixa Cego.',
            '2. Observe o Checklist 100% verde (exibindo C6 Pay, OFX e Caixa Cego apenas como opcionais não exigidos) e o seletor ativo em "💳 Conciliar Vendas".',
            '3. Confira que a Diferença no topo reflete exclusivamente o confronto real das vendas digitais (Cartão + Voucher + PIX Maquininha), podendo clicar em "💵 Caixa Completo" a qualquer momento se desejar contar a gaveta física.'
          ],
          uiSnapshot: {
            screenTitle: 'Tela: Conferência de Caixa (/conferencia-caixa) ➔ Barra Superior do Workspace',
            contextElements: ['⚡ Resumido | 🔬 Detalhado', 'Checklist 100%', '💵 Caixa Completo'],
            targetButtonLabel: '💳 Conciliar Vendas 👆 Clique Aqui',
            targetButtonPosition:
              'Barra superior da Conferência de Caixa, imediatamente ao lado do seletor Resumido / Detalhado',
            visualPreviewVariant: 'hub-account-limits'
          },
          quickAction: {
            label: 'Abrir Conferência de Caixa',
            route: '/conferencia-caixa'
          }
        }
      },
      {
        id: 'v9-0-9-improvement-rede-multi-terminal-pos-pix-12h-splits',
        category: 'improvements',
        tag: 'MELHORIA',
        badgeColor: 'bg-indigo-500/20 text-indigo-300 border-indigo-500/30',
        title:
          'Auto-Conciliação Cartão PDV ↔ PIX Maquininha, Múltiplos CSVs Rede (12h) e Detecção de 10% Retirados',
        description:
          'Concilia automaticamente vendas lançadas como Cartão/Ticket no PDV e pagas via PIX QR Code na própria maquininha (Rede/C6 Pay), aplica o ajuste de relógio 12h vespertino da Rede também em divisões de conta (Splits 1:N e N:1 entre múltiplos terminais) e sugere automaticamente mesas em que a taxa de serviço de 10% foi retirada na maquininha.'
      },
      {
        id: 'v9-0-9-fix-ticket-voucher-normalization-and-unified-diff-bridge',
        category: 'fixes',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-amber-500/20 text-amber-300 border-amber-500/30',
        title:
          'Normalização Automática de Vendas TICKET/Voucher (Fim do Ajuste RelConf/tol.) e Ponte Unificada Cartão + PIX',
        description:
          'Corrige a classificação de recebimentos "TICKET / VOUCHER" na PlanilhaRecebimento (inclusive curando sessões já salvas na nuvem sem reenviar arquivos), eliminando a divergência artificial contra o RelConferencia e exibindo no detalhamento de Cartões/PIX a soma consolidada idêntica ao painel principal.'
      }
    ]
  },
  {
    version: '9.0.8',
    date: '28/12/2026',
    summary:
      'Recado e Pausa Programada por Período da IA (Recesso, Férias e Feriados com Despausa Automática, Presets 04/01, Bloqueio de Pedidos e Conversa Contextual Inteligente) / Servidor v8.7.9 (v9.0.8)',
    notes: [
      {
        id: 'v9-0-8-ai-scheduled-period-recess-notice-auto-unpause',
        category: 'features',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
        title:
          'Recado / Pausa Programada por Período da IA (Recesso, Férias e Feriados com Despausa Automática)',
        description:
          'Permite configurar em 1 clique no card "Robô I.A" da barra lateral (ou no menu "Recursos ⌄" do Chat e em /settings/automation) uma mensagem personalizada com início e fim/retorno exatos (incluindo modelo rápido "🎆 Recesso — Retorno 04/01"), bloqueando pedidos durante o período, mantendo a IA conversando contextualmente sem repetir textos mecanicamente e encerrando/despausando sozinha no segundo exato do fim do período.',
        guide: {
          moduleGroup: 'chat-header',
          moduleLabel: 'Barra Lateral (Card Robô I.A) • Topo do Chat (Recursos ⌄) • Automação',
          purpose:
            'Programar com antecedência ou ativar imediatamente avisos de recesso de fim de ano, férias coletivas, feriados ou manutenção com data/hora exata de início e retorno — pausando novos pedidos com segurança, mantendo a IA respondendo dúvidas de forma natural e retomando a operação normal automaticamente sem depender de ação manual.',
          whereToAccess: [
            '1. Na Barra Lateral Esquerda, logo abaixo do switch "Robô I.A", clique no botão "🏖️ Recado por Período / Recesso"',
            '2. Alternativa no Chat (/chat): clique no menu "Recursos ⌄" no cabeçalho superior e selecione "🏖️ Recado por Período / Recesso"',
            '3. Alternativa em Configurações: acesse Menu Lateral ➔ Configurações ➔ Automação (/settings/automation) e clique em "Configurar Recado por Período"'
          ],
          howToTest: [
            '1. Clique em "🏖️ Recado por Período / Recesso" abaixo do switch "Robô I.A" na barra lateral esquerda.',
            '2. Escolha um modelo rápido (ex: "🎆 Recesso — Retorno 04/01") ou personalize o título, período de início/fim e a mensagem ao cliente, mantendo "Bloquear lançamento de novos pedidos" e "Manter IA conversando contextualmente" marcados.',
            '3. Clique em Salvar e observe o selo "🏖️ Em Recesso até ..." (ou "🗓️ Recado agendado"): envie uma mensagem de teste pelo WhatsApp para validar o aviso cordial sem repetição mecânica e a despausa automática exata ao atingir o horário final.'
          ],
          uiSnapshot: {
            screenTitle: 'Tela: Barra Lateral Esquerda (Card Robô I.A) & Topo do Chat (/chat)',
            contextElements: ['🤖 Robô I.A Ativo', '⚡ Recursos ⌄', '🎆 Preset Retorno 04/01'],
            targetButtonLabel: '🏖️ Recado por Período / Recesso 👆 Clique Aqui',
            targetButtonPosition:
              'Logo abaixo do switch global "Robô I.A" na barra lateral esquerda (também disponível em "Recursos ⌄" no topo do Chat e em /settings/automation)',
            visualPreviewVariant: 'chat-header-modify'
          },
          quickAction: {
            label: 'Abrir Automação & Recado por Período',
            route: '/settings/automation'
          }
        }
      },
      {
        id: 'v9-0-8-improvement-contextual-ai-vision-closed-checkout-recess',
        category: 'improvements',
        tag: 'MELHORIA',
        badgeColor: 'bg-indigo-500/20 text-indigo-300 border-indigo-500/30',
        title:
          'Conversa Contextual Inteligente durante o Recesso (Leitura Vision de Loja Fechada & Anti-Repetição)',
        description:
          'Interpreta prints Vision do cardápio/checkout fechado como reflexo esperado do recesso (sem gerar falsos alertas de instabilidade técnica) e responde naturalmente a dúvidas de cardápio, preços e data de retorno sem repetir o texto inteiro do comunicado a cada nova mensagem do cliente.'
      },
      {
        id: 'v9-0-8-improvement-dual-layer-auto-unpause-realtime',
        category: 'improvements',
        tag: 'MELHORIA',
        badgeColor: 'bg-indigo-500/20 text-indigo-300 border-indigo-500/30',
        title:
          'Despausa Automática em Dupla Camada (Fuso America/Sao_Paulo + Varredura SnoozeManager 30s)',
        description:
          'Combina avaliação instantânea por timestamp no fuso America/Sao_Paulo no milissegundo final do período com varredura contínua do SnoozeManager a cada 30 segundos, gravando auto_unpaused_at no banco e atualizando todos os indicadores do painel via Realtime sem atraso.'
      },
      {
        id: 'v9-0-8-fix-period-notice-sovereignty-over-gastrofood-anextopening',
        category: 'fixes',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-rose-500/20 text-rose-300 border-rose-500/30',
        title:
          'Soberania do Recado por Período sobre o ANextOpening Diário do GastroFood',
        description:
          'Sobrepõe o horário diário padrão ANextOpening retornado pelo ERP GastroFood enquanto o período programado estiver ativo, impedindo a IA de informar erroneamente "abrimos amanhã" ou "abrimos segunda-feira" durante um recesso ou férias de vários dias.'
      }
    ]
  },
  {
    version: '9.0.7',
    date: '23/12/2026',
    summary:
      'Correção Crítica na Aba “🤖 Conversar com IA” (Eliminação do Erro t.trim is not a function ao Abrir Painel) e Blindagem Defensiva de Strings em 129 Pontos do Chat (v9.0.7)',
    notes: [
      {
        id: 'v9-0-7-fix-conversar-com-ia-contact-badge-trim-crash',
        category: 'fixes',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-rose-500/20 text-rose-300 border-rose-500/30',
        title:
          'Correção Imediata da Falha de Renderização (t.trim is not a function) ao Abrir a Aba "🤖 Conversar com IA"',
        description:
          'Correção imediata da falha de renderização (TypeError: t.trim is not a function) ao abrir ou enviar orientações pela aba "🤖 Conversar com IA" no cabeçalho do contato ativo.'
      },
      {
        id: 'v9-0-7-improvement-defensive-string-safety-129-ast-callsites',
        category: 'improvements',
        tag: 'MELHORIA',
        badgeColor: 'bg-indigo-500/20 text-indigo-300 border-indigo-500/30',
        title:
          'Blindagem Defensiva de Tipagem em Helpers de Contato, Telefone e Texto (129 Pontos Auditados via AST)',
        description:
          'Blindagem defensiva de tipagem em getContactDisplayName, formatPhoneNumber, formatDisplayPhone e renderMessageText (129 chamadas auditadas via AST) contra objetos ou valores não-string em tempo real.'
      }
    ]
  },
  {
    version: '9.0.6',
    date: '23/12/2026',
    summary:
      'Novo Botão “🤖 Conversar com IA” com Diretriz Soberana na Conversa, Radar Ao Vivo de Disponibilidade GastroFood (Produtos e Acompanhamentos), Confirmação Assistida 3m+3m com Auto-Lançamento de Pedidos e Memória Viva de Continuidade Ontem (D-1) + Hoje (D0) / Servidor v8.7.8 (v9.0.6)',
    notes: [
      {
        id: 'v9-0-6-conversar-com-ia-sovereign-steering-tab',
        category: 'features',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
        title:
          'Botão Dedicado "🤖 Conversar com IA" no Chat (Diretriz Soberana na Conversa & Correção Imediata de Rota)',
        description:
          'Nova aba dedicada "🤖 Conversar com IA" posicionada entre Anotação CRM e Agendar na barra inferior do chat: permite ao operador orientar a IA sobre o atendimento específico por texto, áudio ou imagem para corrigir a rota e falar com o cliente imediatamente quando necessário, mantendo a diretriz soberana ativa durante toda a conversa (com bloqueio pré-pedido contra itens proibidos pelo operador) e preservando Anotação CRM 100% exclusiva para notas privadas da equipe.',
        guide: {
          moduleGroup: 'chat-composer',
          moduleLabel: 'Chat ao Vivo • Barra Inferior de Atendimento ("🤖 Conversar com IA")',
          purpose:
            'Dar ao operador controle cirúrgico em tempo real sobre a IA dentro de um atendimento específico — corrigindo resumos, informando indisponibilidades pontuais ou instruindo abordagens personalizadas por texto, áudio ou print, sem misturar com as notas internas privadas do CRM.',
          whereToAccess: [
            '1. Menu Lateral Esquerdo ➔ Conversas (/chat)',
            '2. Abra qualquer conversa ativa na lista de atendimentos',
            '3. Na barra inferior de digitação (entre os botões "Anotação CRM" e "Agendar"), clique na aba violeta "🤖 Conversar com IA"'
          ],
          howToTest: [
            '1. Abra uma conversa de teste no Chat ao Vivo (/chat) e clique na aba "🤖 Conversar com IA" na barra inferior.',
            '2. Envie uma instrução (ex: "Avise o cliente que a Banana Frita acabou hoje e ofereça Mandioca Frita no lugar").',
            '3. Verifique o cartão violeta na timeline com o texto integral enviado ao cliente e confirme que, nos turnos seguintes dessa conversa, a IA mantém a restrição soberana ativa.'
          ],
          uiSnapshot: {
            screenTitle: 'Tela: Chat ao Vivo (/chat) ➔ Barra Inferior do Compositor de Mensagens',
            contextElements: ['💬 WhatsApp', '📝 Anotação CRM', '📅 Agendar'],
            targetButtonLabel: '🤖 Conversar com IA 👆 Clique Aqui',
            targetButtonPosition:
              'Barra inferior de digitação do Chat ao Vivo (/chat), posicionado exatamente entre "Anotação CRM" e "Agendar"',
            visualPreviewVariant: 'chat-order-cart'
          },
          quickAction: {
            label: 'Ir para a Barra do Chat (/chat)',
            route: '/chat',
            chatAction: 'highlight-composer'
          }
        }
      },
      {
        id: 'v9-0-6-gastrofood-live-store-availability-radar',
        category: 'features',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
        title:
          'Radar Ao Vivo de Disponibilidade da Loja no GastroFood (Produtos, Categorias e Acompanhamentos)',
        description:
          'Consulta em lote ValidateProductsByDisponibility + ValidateGroupsByDisponibility direto no ERP GastroFood em tempo real (~165ms, cache de 60s por loja e forceRefresh imediato quando o cliente questiona "não tem?" / "acabou?"), filtrando todas as etapas de adicionais e impedindo a IA de sugerir, confirmar ou lançar pratos e acompanhamentos pausados mesmo quando presentes na Base RAG ou nos pedidos favoritos do cliente.',
        guide: {
          moduleGroup: 'baileys-hub-catalog',
          moduleLabel: 'Integração GastroFood ERP • Radar Ao Vivo de Disponibilidade (60s + ForceRefresh)',
          purpose:
            'Eliminar ofertas de pratos ou acompanhamentos que a cozinha acabou de pausar no PDV GastroFood, garantindo que o cardápio consultado pela IA e o firewall de fechamento reflitam o estoque real da loja em segundos.',
          whereToAccess: [
            '1. Ativo automaticamente em todas as conversas com integração GastroFood no Chat ao Vivo (/chat)',
            '2. Também auditável via Central Baileys v7 ➔ Aba "🛍️ Catálogo & GastroFood" e nos logs/notas de bloqueio preventivo do pedido'
          ],
          howToTest: [
            '1. Pause um acompanhamento ou prato no PDV GastroFood (ex: "Banana Frita").',
            '2. Pelo WhatsApp do cliente, pergunte pelos acompanhamentos do prato ou peça o item pausado (mesmo sendo favorito anterior do cliente).',
            '3. Confirme que a IA informa imediatamente que o item está indisponível hoje e oferece apenas as opções ativas no GastroFood.'
          ],
          uiSnapshot: {
            screenTitle: 'Tela: Chat ao Vivo (/chat) & Central GastroFood ➔ Validação Ao Vivo de Estoque',
            contextElements: ['📡 ValidateProducts (60s)', '🥗 ValidateGroups Ao Vivo', '🛡️ Firewall Anti-Pausado'],
            targetButtonLabel: '🛍️ Ver Conversas & Cardápio Ao Vivo 👆 Clique Aqui',
            targetButtonPosition:
              'Atendimento automático no Chat ao Vivo (/chat) integrado em tempo real ao ERP GastroFood',
            visualPreviewVariant: 'hub-catalog-gastrofood'
          },
          quickAction: {
            label: 'Abrir Chat ao Vivo (/chat)',
            route: '/chat',
            chatAction: 'highlight-header'
          }
        }
      },
      {
        id: 'v9-0-6-order-confirmation-3m-3m-auto-launch',
        category: 'features',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
        title:
          'Confirmação Assistida 3m + 3m com Auto-Lançamento Seguro de Pedidos (OrderConfirmationFollowUpManager)',
        description:
          'Novo guardião proativo OrderConfirmationFollowUpManager: quando a IA apresenta o resumo completo do pedido (itens, endereço, pagamento e total validados em 6 gates) perguntando "Posso confirmar?", aguarda 3 minutos de silêncio para enviar um lembrete cordial e, persistindo mais 3 minutos sem resposta (+6m), lança automaticamente o pedido no GastroFood avisando o cliente com o número oficial (ou link Pix Status=1 honesto, ou solicitando substituição se algum item foi pausado nesse meio-tempo).',
        guide: {
          moduleGroup: 'baileys-hub-crm',
          moduleLabel: 'Conversão Delivery & Follow-up • Regra 3m + 3m Pós-Resumo Completo',
          purpose:
            'Impedir que clientes que montaram 100% do pedido mas distraíram-se na última pergunta ("Posso confirmar?") fiquem sem receber seu almoço/jantar — convertendo o pedido com segurança em 6 minutos sem duplicidade.',
          whereToAccess: [
            '1. Menu Lateral Esquerdo ➔ Conversas (/chat)',
            '2. Abra uma conversa onde a IA acabou de enviar o resumo final completo aguardando confirmação do cliente',
            '3. Acompanhe na conversa o lembrete automático em +3m e o lançamento seguro no GastroFood em +6m caso o cliente permaneça em silêncio'
          ],
          howToTest: [
            '1. Monte um pedido completo pelo WhatsApp até a IA exibir o resumo final com itens, endereço, forma de pagamento, valor total e "Posso confirmar?".',
            '2. Permaneça sem responder por 3 minutos e verifique o recebimento do lembrete gentil de confirmação.',
            '3. Aguarde mais 3 minutos sem responder (+6m total) e confirme que o pedido é lançado uma única vez no GastroFood com aviso imediato do número do pedido ao cliente (ou cancelado instantaneamente se o cliente responder antes).'
          ],
          uiSnapshot: {
            screenTitle: 'Tela: Chat ao Vivo (/chat) ➔ Follow-up 3m + Auto-Lançamento 6m no GastroFood',
            contextElements: ['📋 Resumo 6-Gates', '⏱️ Lembrete +3m', '🚀 Auto-Launch +6m'],
            targetButtonLabel: '⚡ Acompanhar Conversão no Chat 👆 Clique Aqui',
            targetButtonPosition:
              'Thread de mensagens do Chat ao Vivo (/chat) com registro automático no painel lateral do CRM',
            visualPreviewVariant: 'hub-labels-crm'
          },
          quickAction: {
            label: 'Acompanhar no Chat ao Vivo (/chat)',
            route: '/chat',
            chatAction: 'highlight-composer'
          }
        }
      },
      {
        id: 'v9-0-6-d1-d0-continuity-memory-post-human',
        category: 'features',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
        title:
          'Memória Viva de Continuidade Ontem (D-1) + Hoje (D0) Pós-Intervenção Humana',
        description:
          'Novo motor ConversationContinuityEngine que consolida mensagens de clientes, falas de operadores humanos ([ATENDENTE HUMANO DA LOJA]:), notas CRM e pedidos de ontem (D-1) + hoje (D0), preservando o contexto de retratações, incidentes ou combinados mesmo após cliques em "Resolver" ou intervalos >6h, isolando pedidos de ontem do preparo de hoje e suprimindo saudações frias de recepção.',
        guide: {
          moduleGroup: 'chat-bubble',
          moduleLabel: 'Inteligência Contextual • Memória Contínua D-1 + D0 & Pós-Atendimento Humano',
          purpose:
            'Garantir que a IA nunca trate um cliente em acompanhamento recente (como um pedido de desculpas ou cortesia combinada ontem/hoje por um atendente humano) como se fosse um desconhecido começando do zero.',
          whereToAccess: [
            '1. Menu Lateral Esquerdo ➔ Conversas (/chat)',
            '2. Abra qualquer conversa que teve interação humana, anotação CRM ou atendimento entre ontem (D-1) e hoje (D0)',
            '3. Ao devolver a conversa para a IA (ou após o cliente responder horas depois), observe a continuidade natural sem resetar para saudação fria'
          ],
          howToTest: [
            '1. Em uma conversa atendida por um operador humano (com retratação ou combinado registrado entre ontem e hoje) e marcada como Resolvida.',
            '2. Envie uma resposta curta pelo WhatsApp do cliente (ex: "Ok, obrigado" ou "Oi, vou querer pedir hoje").',
            '3. Confirme que a IA reconhece o contexto anterior com empatia, não dispara saudação robótica fria e não confunde o pedido de ontem como pedido em preparo hoje.'
          ],
          uiSnapshot: {
            screenTitle: 'Tela: Chat ao Vivo (/chat) ➔ Linha do Tempo Contínua Ontem (D-1) + Hoje (D0)',
            contextElements: ['👤 Operador Humano', '🧠 Memória D-1 + D0', '🤝 Pós-Resolver Contínuo'],
            targetButtonLabel: '💬 Abrir Conversas com Memória Viva 👆 Clique Aqui',
            targetButtonPosition:
              'Histórico central da conversa no Chat ao Vivo (/chat) integrado ao perfil contínuo do contato',
            visualPreviewVariant: 'chat-history-sync'
          },
          quickAction: {
            label: 'Ir para o Chat ao Vivo (/chat)',
            route: '/chat',
            chatAction: 'highlight-header'
          }
        }
      },
      {
        id: 'v9-0-6-fix-copilot-260-char-truncation-and-ready-label',
        category: 'fixes',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-rose-500/20 text-rose-300 border-rose-500/30',
        title:
          'Fim do Texto Truncado em 260 Caracteres e da Frase "pronta para envio" nas Respostas do Copiloto / Conversar com IA',
        description:
          'Renderiza integralmente mensagens longas multi-parágrafo em blocos de citação completos (<blockquote>) nos cartões do Copiloto/Conversar com IA sem cortar em 260 caracteres e informa com exatidão quando a mensagem já foi enviada ao WhatsApp do cliente em vez de exibir "pronta para envio".'
      },
      {
        id: 'v9-0-6-fix-optimistic-copilot-launch-on-paused-item',
        category: 'fixes',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-rose-500/20 text-rose-300 border-rose-500/30',
        title:
          'Bloqueio de Confirmação Otimista no Copiloto Quando Item Está Pausado ou Bloqueado pelo Operador',
        description:
          'Impede que o Copiloto CRM ou a ferramenta Enviar_pedido_gastrofood confirme lançamento otimista quando qualquer prato ou acompanhamento está pausado no GastroFood ou proibido por diretriz ativa do operador, comunicando a indisponibilidade real e solicitando substituição ao cliente.'
      },
      {
        id: 'v9-0-6-fix-silent-fuzzy-swap-on-paused-sides',
        category: 'fixes',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-rose-500/20 text-rose-300 border-rose-500/30',
        title:
          'Bloqueio Contra Fuzzy-Swap Silencioso de Acompanhamentos Pausados',
        description:
          'Bloqueia a substituição aproximada silenciosa de acompanhamentos pausados (como Banana Frita ou Arroz puxado no Brócolis) por outros adicionais de grafia semelhante durante a resolução de itens do pedido, exigindo escolha explícita do cliente.'
      },
      {
        id: 'v9-0-6-improvement-sub-ms-fingerprint-continuity-cache',
        category: 'improvements',
        tag: 'MELHORIA',
        badgeColor: 'bg-indigo-500/20 text-indigo-300 border-indigo-500/30',
        title:
          'Cache Incremental <0,1ms por Fingerprint na Memória D-1 + D0',
        description:
          'Adiciona cache incremental por fingerprint (mensagens, notas CRM, diretrizes de operador e pedidos do dia) com formatação singleton de fuso horário, entregando leituras repetidas em menos de 0,1ms com invalidação instantânea a cada novo evento.'
      },
      {
        id: 'v9-0-6-improvement-violet-ai-steering-timeline-cards',
        category: 'improvements',
        tag: 'MELHORIA',
        badgeColor: 'bg-indigo-500/20 text-indigo-300 border-indigo-500/30',
        title:
          'Cartões Violetas Dedicados na Timeline para "🤖 Conversar com IA"',
        description:
          'Destaca na timeline do chat as instruções enviadas via "Conversar com IA" e os respectivos relatórios de execução da IA com identidade visual violeta exclusiva, separando-as claramente das anotações internas privadas da equipe em âmbar.'
      },
      {
        id: 'v9-0-6-improvement-bidirectional-gastrofood-pause-unpause-sync',
        category: 'improvements',
        tag: 'MELHORIA',
        badgeColor: 'bg-indigo-500/20 text-indigo-300 border-indigo-500/30',
        title:
          'Sincronização Bidirecional Automática Quando a Loja Pausa ou Despausa Itens no GastroFood',
        description:
          'Sincroniza automaticamente o estado local de produtos e opções adicionais em ambas as direções — marcando indisponíveis quando pausados no PDV e reativando imediatamente (reactivatedDbOptionIds) assim que a loja despausa o item no GastroFood.'
      }
    ]
  },
  {
    version: '9.0.5',
    date: '23/12/2026',
    summary:
      'Conversão Automática em 2 Níveis de Pedido Pix Pendente para Cartão/Dinheiro (Status=1 ➔ PDV), Follow-up Proativo de 15 Minutos no Pix (PixFollowUpManager), Firewall Anti-Alucinação de Status ao Vivo no GastroFood e Deduplicação de Notas CRM / Servidor v8.7.7 (v9.0.5)',
    notes: [
      {
        id: 'v9-0-5-two-tier-unpaid-pix-conversion',
        category: 'features',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
        title:
          'Conversão Automática em 2 Níveis de Pedido Pix Pendente (Status=1) para Cartão ou Dinheiro na Entrega',
        description:
          'Nova ferramenta nativa Alterar_pagamento_pedido_pendente (+ PixSwitchSafetyNet) que converte pedidos retidos em Status=1 (Aguardando Pix Online) para Cartão de Crédito, Cartão de Débito ou Dinheiro (com cálculo e validação de troco) diretamente pelo WhatsApp: Nível 1 executa atualização direta in-place (PATCH BnPedidoPagamento + PATCH BnPedido Status=2 + POST EnviarPedidoParaSocket PDV) invalidando o link /pix/:code antigo como CONVERTED; Nível 2 aciona fallback automático FinalizeOrder liberando um novo pedido para a cozinha e cancelando o Pix anterior (Status=9 / SUPERSEDED) sem perda de venda.',
        guide: {
          moduleGroup: 'baileys-hub-catalog',
          moduleLabel: 'IA de Atendimento & Delivery GastroFood • Troca Automática Pix ➔ Entrega',
          purpose:
            'Resgatar vendas imediatamente quando o cliente desiste de pagar o Pix Online (ou tem instabilidade no app do banco) e pede para pagar na maquininha ou em dinheiro na entrega — liberando o pedido no PDV/cozinha automaticamente sem depender de intervenção manual do caixa.',
          whereToAccess: [
            '1. Menu Lateral Esquerdo ➔ Conversas (/chat)',
            '2. Selecione qualquer conversa com pedido GastroFood em Status=1 (Aguardando Pagamento Pix Online)',
            '3. Acompanhe na thread do Chat e nas Notas Internas do CRM (painel lateral direito) a conversão automática quando o cliente envia "Muda para cartão de crédito/débito" ou "Vou pagar em dinheiro"'
          ],
          howToTest: [
            '1. Gere um pedido de teste com pagamento Pix Online no WhatsApp (Status=1 com link /pix/:code pendente).',
            '2. Envie pelo WhatsApp do cliente: "Pode mudar para cartão de crédito na entrega?" (ou "Dinheiro, troco para 100").',
            '3. Confirme que a IA converte o pedido no GastroFood (Status=2 no PDV ou novo pedido FinalizeOrder com cancelamento do Pix antigo), invalida a página /pix/:code e registra 1 nota consolidada no CRM.'
          ],
          uiSnapshot: {
            screenTitle: 'Tela: Chat ao Vivo (/chat) ➔ Conversa com Pedido GastroFood & Painel CRM',
            contextElements: ['🧾 Pedido Pix Status=1', '💳 Troca Crédito/Débito/Dinheiro', '🖨️ Cupom PDV'],
            targetButtonLabel: '💬 Abrir Conversas Delivery 👆 Clique Aqui',
            targetButtonPosition:
              'Lista principal do Chat ao Vivo (/chat) com histórico da conversa e Notas Internas do CRM à direita',
            visualPreviewVariant: 'hub-catalog-gastrofood'
          },
          quickAction: {
            label: 'Ir para o Chat ao Vivo (/chat)',
            route: '/chat',
            chatAction: 'highlight-header'
          }
        }
      },
      {
        id: 'v9-0-5-pix-15m-consultative-followup',
        category: 'features',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
        title:
          'Follow-up Consultivo Automático em 15 Minutos para Pix Não Pago (PixFollowUpManager + Auto-Cura C6)',
        description:
          'Novo motor proativo PixFollowUpManager que monitora links Pix pendentes há 15 minutos (com trava idempotente followup_sent_at e suspensão automática em APP_ENV=alpha): consulta o BnPedido ao vivo no GastroFood antes de enviar mensagem, auto-cura silenciosamente para PAID caso o webhook C6 já tenha liberado o pedido (Status 2/3/11/13) e, se continuar em Status=1, envia um único lembrete consultivo cordial oferecendo ajuda com o código Pix ou troca imediata para Cartão/Dinheiro na entrega.',
        guide: {
          moduleGroup: 'baileys-hub-crm',
          moduleLabel: 'Recuperação de Vendas & CRM • Follow-up Inteligente de Pix Pendente (15m)',
          purpose:
            'Evitar que pedidos Pix esquecidos em Status=1 fiquem retidos fora da cozinha sem o cliente perceber — avisando com educação aos 15 minutos que a cozinha aguarda a confirmação ou oferecendo trocar para pagamento na entrega em 1 resposta.',
          whereToAccess: [
            '1. Menu Lateral Esquerdo ➔ Conversas (/chat)',
            '2. Abra a conversa de um cliente com link Pix gerado há mais de 15 minutos ainda não pago',
            '3. Confira na conversa a mensagem consultiva automática do PixFollowUpManager e no painel lateral direito as Notas Internas do CRM'
          ],
          howToTest: [
            '1. Abra o Chat ao Vivo (/chat) e localize uma conversa com link Pix pendente (Status=1).',
            '2. Após 15 minutos sem pagamento no banco (e dentro da janela operacional de 90 minutos), verifique que a IA envia apenas 1 follow-up consultivo oferecendo reenviar o Pix ou mudar para cartão/dinheiro.',
            '3. Caso o cliente já tenha pago via C6 no ERP antes da varredura, confirme que o link é auto-curado para PAID sem enviar lembrete desnecessário.'
          ],
          uiSnapshot: {
            screenTitle: 'Tela: Chat ao Vivo (/chat) ➔ Thread de Recuperação Pix 15m & Notas CRM',
            contextElements: ['⏱️ Pix Pendente 15m', '🏦 Auto-Cura C6 ERP', '📝 Nota Interna CRM'],
            targetButtonLabel: '⚡ Ver Atendimento Pix no Chat 👆 Clique Aqui',
            targetButtonPosition:
              'Área central de mensagens do Chat ao Vivo (/chat) e aba lateral de Notas do Contato/CRM',
            visualPreviewVariant: 'hub-labels-crm'
          },
          quickAction: {
            label: 'Acompanhar no Chat ao Vivo (/chat)',
            route: '/chat',
            chatAction: 'highlight-composer'
          }
        }
      },
      {
        id: 'v9-0-5-gastrofood-live-status-anti-hallucination-firewall',
        category: 'fixes',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-rose-500/20 text-rose-300 border-rose-500/30',
        title:
          'Firewall Anti-Alucinação de Cozinha em Consultas "Vai demorar?" / "?" Validando BnPedido.Status ao Vivo',
        description:
          'Injeta verificação pré-turno ao vivo no GastroFood (BnPedido.Status + ALERTA CRÍTICO no contexto do dia com upgrade automático para EM_PREPARO quando há cupom impresso no PDV) e aplica firewall de saída no agent.js que bloqueia frases falsas como "sendo preparado na cozinha" ou "finalizando o preparo" caso o pedido ainda esteja em Status=1 aguardando confirmação do Pix.'
      },
      {
        id: 'v9-0-5-unbiased-payment-memory-no-default-pix',
        category: 'fixes',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-rose-500/20 text-rose-300 border-rose-500/30',
        title:
          'Fim da Pré-Seleção Indevida de Pix sem Escolha Explícita & Memória Imparcial de Pagamento Preferido',
        description:
          'Exclui pedidos Pix não pagos (Status=1) do cálculo de preferred_payment em contact-profile-memory.js, contabiliza com precisão o método mais frequente real do histórico pago do cliente e reforça o guardrail PROIBIDO ASSUMIR PIX para exigir confirmação explícita da forma de pagamento no pedido atual.'
      },
      {
        id: 'v9-0-5-crm-note-burst-dedup-and-autorag-guard',
        category: 'fixes',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-rose-500/20 text-rose-300 border-rose-500/30',
        title:
          'Deduplicação de Notas CRM em Rajadas de Mensagens & Bloqueio de Auto-Aprendizado RAG Enviesado',
        description:
          'Consolida notas internas de CRM e alertas durante rajadas rápidas de mensagens do cliente (gerando 1 nota limpa em vez de duplicatas em cascata, além de impedir falsas notas quando o tipo de cartão ainda requer confirmação Crédito vs Débito) e adiciona travas anti-envenenamento no AutoRagTrainer contra respostas transitórias de status/pagamento.'
      },
      {
        id: 'v9-0-5-utf16le-live-order-stream-reconstruction',
        category: 'improvements',
        tag: 'MELHORIA',
        badgeColor: 'bg-indigo-500/20 text-indigo-300 border-indigo-500/30',
        title:
          'Reconstrução ao Vivo de Pedidos via Streams UTF-16LE (ClienteJson / EnderecoJson) & Cache Pix Monotônico',
        description:
          'Permite reconstruir integralmente o payload FinalizeOrder a partir dos streams binários UTF-16LE (ClienteJson, EnderecoJson, ListaPedidoItem e ListaItemCustomizado) do GastroFood mesmo quando o pedido original não possui snapshot em cache, além de sincronismo monotônico entre pix_payment_links e cache LRU em memória.'
      },
      {
        id: 'v9-0-5-gate6-ticket-autoresolve-and-tristate-printer',
        category: 'improvements',
        tag: 'MELHORIA',
        badgeColor: 'bg-indigo-500/20 text-indigo-300 border-indigo-500/30',
        title:
          'Coordenação do Gate 6 no TicketAutoResolveManager & Status Tri-State da Impressora Térmica',
        description:
          'Sincroniza o Gate 6 do TicketAutoResolveManager para aguardar o follow-up de 15m e respeitar janela de graça pós-lembrete antes de expirar links abandonados com nota explicativa no CRM, além de normalizar alertas da impressora térmica em texto limpo com diferenciação tri-state (impresso, proteção anti-duplicidade 30m ou não configurado).'
      }
    ]
  },
  {
    version: '9.0.4',
    date: '21/12/2026',
    summary:
      'Auto-Recuperação Inteligente Pós-Hibernação (Wake-From-Sleep Realtime & Supabase Retry Guard), Cache Negativo de 30 Minutos para Avatares Privados do WhatsApp, Degradação Limpa HTTP 200 em profilePictureUrl/fetchStatus (Fim dos Falsos 403 WABIZ_XMPP_FORBIDDEN), Tolerância 3-Strikes nos Canais WebSocket e Pausa Offline/Aba Oculta no Monitor de Agendamentos / Servidor v8.7.6 (v9.0.4)',
    notes: [
      {
        id: 'v9-0-4-wake-from-sleep-resilience-and-private-avatar-cache',
        category: 'features',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
        title:
          'Auto-Recuperação Inteligente Pós-Hibernação (Wake-From-Sleep Realtime & Supabase) + Cache de 30 Minutos para Avatares Privados',
        description:
          'Novo motor global de detecção de transição de sono/rede (createWakeAndNetworkTransitionTracker com detecção síncrona de salto de relógio >5s, heartbeat de 2s e janela de estabilização de 10s) aliado ao cache negativo de 30 minutos (globalProfilePictureNegativeCache + deduplicação in-flight por instanceId:jid) para contatos com foto de perfil privada ou ausente no WhatsApp — reconectando sockets silenciosamente ao reabrir o notebook e zerando consultas repetidas de avatar.',
        guide: {
          moduleGroup: 'system',
          moduleLabel: 'Chat ao Vivo & Observabilidade • Resiliência Pós-Hibernação & Cache de Avatares',
          purpose:
            'Garantir que, ao reabrir a tampa do notebook ou recuperar o Wi-Fi, os canais Realtime e consultas de leitura do Supabase se auto-recuperem sem disparar falsos alarmes de timeout ou queda de canal, além de memorizar por 30 minutos contatos que ocultam a foto no WhatsApp para acelerar a navegação entre conversas.',
          whereToAccess: [
            '1. Menu Lateral Esquerdo ➔ Conversas (/chat) — o cache inteligente de 30m atua automaticamente ao carregar a lista e abrir conversas de contatos sem foto pública',
            '2. Canto Inferior Direito ➔ Botão Flutuante do Cockpit DevLogger 360° ➔ Aba "🚨 Central 360°"',
            '3. Clique em "🔄 Sincronizar Nós" (ou inspecione o farol em tempo real após suspender/retomar o computador) para validar a operação limpa sem alertas falsos'
          ],
          howToTest: [
            '1. Abra o Chat ao Vivo (/chat) e clique em contatos que não exibem foto de perfil pública no WhatsApp: o avatar padrão é aplicado instantaneamente sem erros 403 e sem repetir chamadas nos próximos 30 minutos.',
            '2. Suspenda/hiberne o computador (ou alterne a aba após período inativo) e retorne ao sistema: os canais Realtime (chat, inbox e etiquetas) reconectam silenciosamente em background.',
            '3. Abra o Cockpit DevLogger 360° no canto inferior direito e confirme que nenhum falso erro WABIZ_XMPP_FORBIDDEN, REALTIME_*_CHANNEL_ERROR ou HTTP_TIMEOUT transitório foi disparado.'
          ],
          uiSnapshot: {
            screenTitle: 'Tela: Chat ao Vivo (/chat) & Cockpit DevLogger 360° (Monitor de Saúde Realtime)',
            contextElements: ['👤 Avatar com Cache 30m', '🟢 Realtime Auto-Reconnect', '🏢 Empresa Atual'],
            targetButtonLabel: '🔄 Sincronizar Nós 👆 Clique Aqui',
            targetButtonPosition:
              'Barra superior do Cockpit DevLogger 360° (canto inferior direito da tela) e carregamento automático de avatares no Chat (/chat)',
            visualPreviewVariant: 'hub-account-limits'
          },
          quickAction: {
            label: 'Ir para o Chat ao Vivo (/chat)',
            route: '/chat',
            chatAction: 'highlight-header'
          }
        }
      },
      {
        id: 'v9-0-4-profile-picture-privacy-clean-200-degradation',
        category: 'fixes',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-rose-500/20 text-rose-300 border-rose-500/30',
        title:
          'Degradação Limpa HTTP 200 { result: null } em profilePictureUrl/fetchStatus — Fim dos Falsos Erros 403 WABIZ_XMPP_FORBIDDEN',
        description:
          'Roteia profilePictureUrl e fetchStatus passivamente no endpoint /api/v1/instances/:instanceId/invoke (timeout seguro de 6s sem forçar boot de sessão), convertendo recusas normais de privacidade do contato no WhatsApp (not-authorized, item-not-found, forbidden, 401/403/404) em HTTP 200 { ok: true, result: null, skipped: true, reason: "privacy_or_no_photo" } sem mascarar falhas reais de permissão em catálogo WABiz ou grupos.'
      },
      {
        id: 'v9-0-4-supabase-retry-scope-abort-error-guard',
        category: 'fixes',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-rose-500/20 text-rose-300 border-rose-500/30',
        title:
          'Respeito ao Escopo de Retry (isSupabaseRetryScopeActive) em AbortError Intermediários do Cliente Supabase',
        description:
          'Corrige o interceptador createInstrumentedFetch para honrar isSupabaseRetryScopeActive(method, url) e transições de sono/offline (didRequestSpanTransition) durante tentativas intermediárias de retry em leituras GET/HEAD, eliminando falsos alertas HTTP_TIMEOUT (8002ms) quando a retentativa automática do Supabase sucede ou cruza hibernação do sistema, mantendo alertas HIGH imediatos em falhas finais reais e mutações.'
      },
      {
        id: 'v9-0-4-realtime-3-strike-channel-tolerance',
        category: 'improvements',
        tag: 'MELHORIA',
        badgeColor: 'bg-indigo-500/20 text-indigo-300 border-indigo-500/30',
        title:
          'Tolerância de 3 Falhas Consecutivas (3-Strike) nos Canais WebSocket realtime_chat, inbox e tenant_labels',
        description:
          'Unifica o rastreamento de saúde dos canais Realtime (main/realtime_chat, inbox e tenant_labels) com reconexão coalescida, backoff progressivo e reset imediato ao atingir SUBSCRIBED, emitindo REALTIME_PERSISTENT_CHANNEL_ERROR apenas após 3 falhas consecutivas com aba visível e online fora da janela de retorno de sono, enquanto erros críticos de schema, RLS ou autenticação continuam reportados na hora.'
      },
      {
        id: 'v9-0-4-schedule-monitor-hidden-offline-pause',
        category: 'improvements',
        tag: 'MELHORIA',
        badgeColor: 'bg-indigo-500/20 text-indigo-300 border-indigo-500/30',
        title:
          'Pausa Inteligente em Aba Oculta/Offline e Projeção Indexada no useScheduleMonitor',
        description:
          'Suspende ticks periódicos de GET /rest/v1/scheduled_messages quando o navegador está offline ou com aba oculta, impede sobreposição de requisições concorrentes (isPollingRef), utiliza projeção enxuta de colunas (SCHEDULED_MESSAGES_POLL_SELECT apoiada por índice composto) e aplica debounce seguro ao retomar visibilidade ou conectividade.'
      }
    ]
  },
  {
    version: '9.0.3',
    date: '20/12/2026',
    summary:
      'Importação em Lote de até 300 NF-e (XML/PDF) em Chunks de 40 Arquivos com Progresso ao Vivo, Retorno Instantâneo (<10ms) de Catálogo WABiz em Chips WhatsApp Pessoal (Fim do TIMEOUT_GET_CATALOG 12s), Canais Auxiliares Realtime Isolados (contact_notes & appointments), Serializador PostgREST Detalhado e Janela Operacional ao Vivo de 60 Minutos no Farol DevLogger 360° / Servidor v8.7.5 (v9.0.3)',
    notes: [
      {
        id: 'v9-0-3-nfe-batch-chunked-upload-300-files',
        category: 'features',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
        title:
          'Importação em Lote de até 300 NF-e (XML/PDF) com Fatiamento Automático em Chunks de 40 Arquivos & Progresso ao Vivo',
        description:
          'Amplia a capacidade do motor ERP/Multer para até 300 arquivos por operação (25 MB/arquivo) e fatia automaticamente grandes remessas no frontend em lotes sequenciais de 40 arquivos (NFE_UPLOAD_BATCH_SIZE = 40), exibindo progresso em tempo real ("Importando lote X/Y") e consolidando contadores de notas criadas, duplicadas chNFe bloqueadas, vínculos automáticos e movimentações de estoque.',
        guide: {
          moduleGroup: 'system',
          moduleLabel: 'Conferência de Caixa & Gestão ERP • Aba "NF-e & Fila Manual"',
          purpose:
            'Permitir que o financeiro/estoque importe centenas de XMLs/PDFs de notas fiscais de compra de uma só vez (fechamento mensal ou carga retroativa de até 300 arquivos) sem estourar limites HTTP/Multer, acompanhando lote a lote com proteção anti-duplicidade pela chave chNFe de 44 dígitos.',
          whereToAccess: [
            '1. Menu Lateral Esquerdo ➔ Conferência de Caixa (/conferencia-caixa)',
            '2. Acesse a seção de Gestão ERP & Estoque e abra a 1ª aba "NF-e & Fila Manual"',
            '3. No card "Importar XML(s) de NF-e", arraste seus arquivos ou clique no botão âmbar "+ Enviar XMLs NF-e"'
          ],
          howToTest: [
            '1. Clique no botão de ação rápida abaixo para abrir a tela Conferência de Caixa (/conferencia-caixa).',
            '2. Na aba "NF-e & Fila Manual", clique em "+ Enviar XMLs NF-e" e selecione múltiplos arquivos XML/PDF (ex.: mais de 40 arquivos de uma só vez, até 300).',
            '3. Observe o botão exibir o progresso ao vivo "Importando lote 1/N (40/Total)..." e confira ao final o painel verde consolidado com notas importadas, duplicadas bloqueadas e movimentos de estoque.'
          ],
          uiSnapshot: {
            screenTitle: 'Tela: Conferência de Caixa & Gestão ERP (/conferencia-caixa) ➔ Aba "NF-e & Fila Manual"',
            contextElements: ['📄 NF-e & Fila Manual', '📦 Estoque & Catálogo', '🛡️ Anti-Duplicidade chNFe'],
            targetButtonLabel: '+ Enviar XMLs NF-e 👆 Clique Aqui',
            targetButtonPosition:
              'Canto direito do card superior "Importar XML(s) de NF-e" na aba NF-e & Fila Manual (botão âmbar com ícone de Upload)',
            visualPreviewVariant: 'hub-catalog-gastrofood'
          },
          quickAction: {
            label: 'Abrir Conferência de Caixa & NF-e (/conferencia-caixa)',
            route: '/conferencia-caixa'
          }
        }
      },
      {
        id: 'v9-0-3-wabiz-personal-chip-catalog-fast-return',
        category: 'fixes',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-rose-500/20 text-rose-300 border-rose-500/30',
        title:
          'Detecção Instantânea (<10ms) de Chip WhatsApp Pessoal no getCatalog — Fim do TIMEOUT_GET_CATALOG (12000ms)',
        description:
          'Detecta preventivamente chips WhatsApp Pessoal (iphone/android via detectInstanceWaPlatform) antes de abrir consulta XMPP WABiz, retornando HTTP 200 { ok: true, skipped: true, isBusinessAccount: false } em menos de 10ms com fallback imediato para cardapio_produtos no Hub Baileys v7 e degradação limpa em erros 403/item-not-found de contas Business sem poluir o DevLogger 360°.'
      },
      {
        id: 'v9-0-3-postgrest-error-serializer-and-console-hygiene',
        category: 'fixes',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-rose-500/20 text-rose-300 border-rose-500/30',
        title:
          'Serializador Detalhado de Erros PostgREST/Supabase & Higienização de Avisos Rotineiros de Troca de Empresa',
        description:
          'Novo formatDetailedSupabaseError extrai code, message, details e hint reais do PostgREST (eliminando logs "[object Object]"), ignora retornos benignos PGRST116/AbortError na barra lateral e rebaixa resets transitórios de filtro/refresh OAuth para console.debug.'
      },
      {
        id: 'v9-0-3-isolated-staggered-realtime-aux-channels',
        category: 'improvements',
        tag: 'MELHORIA',
        badgeColor: 'bg-indigo-500/20 text-indigo-300 border-indigo-500/30',
        title:
          'Isolamento Escalonado de Canais Auxiliares Realtime (contact_notes & appointments)',
        description:
          'Separa as assinaturas Realtime de contact_notes (160ms) e appointments (260ms) em canais independentes com cancelamento determinístico de timers ao alternar de empresa, guarda _intentionalTeardown e backoff controlado de 3 tentativas apenas com aba visível e online.'
      },
      {
        id: 'v9-0-3-devlogger-60m-live-lookback-window',
        category: 'improvements',
        tag: 'MELHORIA',
        badgeColor: 'bg-indigo-500/20 text-indigo-300 border-indigo-500/30',
        title:
          'Janela Operacional ao Vivo de 60 Minutos no Farol do DevLogger 360° & Filtro de Ruídos Auto-Curados',
        description:
          'Limita a hidratação automática de background e o farol vermelho fechado do DevLogger 360° aos últimos 60 minutos operacionais (lookbackMinutes = 60 via isActiveBeaconErrorLog), mantendo a expansão sob demanda de 24h (1440m) nos botões "Hoje" e "Sincronizar Nós" sem ressuscitar alertas históricos já superados.'
      }
    ]
  },
  {
    version: '9.0.2',
    date: '20/12/2026',
    summary:
      'DevLogger 360° com Arquivamento Persistente no Banco (Anti-Zumbi), Isolamento Estrito Empresa Atual ⇄ Global + Infra, Atribuição Fiel de Nó (PROD-C vs ALFA-A vs Frontend), Serialização Completa de Exceptions e Resiliência Não-Bloqueante em Auditorias do SessionManager / Servidor v8.7.4 (v9.0.2)',
    notes: [
      {
        id: 'v9-0-2-devlogger-persistent-ack-and-scope-toggle',
        category: 'features',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
        title:
          'Arquivamento Definitivo no Banco (✓ Arquivar) & Seletor Empresa Atual ⇄ Global + Infra no DevLogger 360°',
        description:
          'Novo endpoint autenticado POST /api/v1/system/logs/ack integrado ao botão "✓ Arquivar" de cada card e à lixeira do DevLogger 360° — marcando incidentes resolvidos em RAM e em public.system_logs para nunca reaparecerem ao recarregar a tela, além de botão de escopo Empresa Atual vs Global + Infra.',
        guide: {
          moduleGroup: 'system',
          moduleLabel: 'Observabilidade SaaS • Cockpit Antigravity DevLogger 360°',
          purpose:
            'Permitir arquivar incidentes já tratados de forma definitiva no banco de dados (impedindo que erros históricos já corrigidos voltem após F5) e isolar 100% os logs da empresa selecionada sem misturar eventos globais de infraestrutura.',
          whereToAccess: [
            '1. Clique no botão flutuante do Terminal/Alerta no canto inferior direito para abrir o Cockpit DevLogger 360°',
            '2. Na aba "🚨 Central 360°", localize a barra de filtros temporais à direita para alternar entre "🏢 Empresa Atual" e "🌐 Global + Infra"',
            '3. Em qualquer card de evento, clique em "✓ Arquivar" (ou no ícone de Lixeira no topo direito) para limpar na hora e arquivar no Supabase'
          ],
          howToTest: [
            '1. Abra o DevLogger 360° em qualquer empresa (ex.: Burguer Plus) e verifique que apenas eventos da própria empresa aparecem por padrão.',
            '2. Clique em "✓ Arquivar" em um evento ou no botão de Lixeira no topo e recarregue a página (F5): o evento arquivado não voltará mais.',
            '3. Se for SuperAdmin, clique em "🏢 Empresa Atual" para alternar para "🌐 Global + Infra" e inspecionar eventos globais rotulados como Global / Infraestrutura.'
          ],
          uiSnapshot: {
            screenTitle: 'Cockpit DevLogger 360° ➔ Aba Central 360° (Cabeçalho do Card & Filtros)',
            contextElements: ['🏢 Empresa Atual', '📋 Copiar Diagnóstico', '🗑️ Limpar & Arquivar'],
            targetButtonLabel: '✓ Arquivar 👆 Clique Aqui',
            targetButtonPosition:
              'Canto superior direito de cada card de erro (ao lado de "📋 Copiar Diagnóstico") e seletor de escopo na barra de filtros',
            visualPreviewVariant: 'hub-account-limits'
          },
          quickAction: {
            label: 'Abrir Logs de Operação & Telemetria (/settings/logs)',
            route: '/settings/logs'
          }
        }
      },
      {
        id: 'v9-0-2-node-attribution-and-error-serialization',
        category: 'fixes',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-rose-500/20 text-rose-300 border-rose-500/30',
        title:
          'Atribuição Fiel PROD-C vs ALFA-A vs Frontend e Fim de "[object Object]" em Logs do Console',
        description:
          'Elimina a duplicação de leitura histórica de system_logs pelo nó ALFA-A, preserva a origem real (Frontend vs PROD-C vs ALFA-A), extrai automaticamente endpoint/método/HTTP status de registros do banco e serializa objetos Error com mensagem e stack completos.'
      },
      {
        id: 'v9-0-2-session-manager-audit-resilience',
        category: 'improvements',
        tag: 'MELHORIA',
        badgeColor: 'bg-indigo-500/20 text-indigo-300 border-indigo-500/30',
        title:
          'Resiliência Não-Bloqueante de Auditoria no SessionManager (8s Timeout & Classificação SUPABASE_RLS)',
        description:
          'Gravações de auditoria em wa_connection_events agora operam com timeout curto de 8s, vinculam tenantId e instanceId reais da sessão e tratam oscilações transitórias de escrita no banco como aviso não-crítico sem gerar falso alarme de queda Baileys XMPP.'
      }
    ]
  },
  {
    version: '9.0.1',
    date: '20/12/2026',
    summary:
      'DevLogger 360° (Nova Central de Observabilidade e Alertas de Automação em Tempo Real nos Nós PROD-C e ALFA-A), Salvamento Blindado de Dados Comerciais & Selo WhatsApp Business vs WhatsApp Pessoal, Blindagem Multi-Tenant & Anti-SSRF no API Gateway e Correções do Copiloto CRM, Auto-Resolução de Tickets e Outbox Baileys v7 / Servidor v8.7.3 (v9.0.1)',
    notes: [
      {
        id: 'v9-0-1-devlogger-360-observability-realtime-alerts',
        category: 'features',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
        title:
          'DevLogger 360° — Nova Central de Observabilidade e Alertas de Automação em Tempo Real',
        description:
          'Reforma completa (-72% de código legado removido) com captura 100% de falhas de automação/IA, HTTP 4xx/5xx, erros lógicos HTTP 200 { ok: false }, timeouts de rede, PostgREST/RLS, Baileys XMPP e monitoramento simultâneo dos nós PROD-C e ALFA-A mesmo com a gaveta fechada.',
        guide: {
          moduleGroup: 'system',
          moduleLabel: 'Observabilidade SaaS • Cockpit Antigravity DevLogger 360° (PROD-C & ALFA-A)',
          purpose:
            'Capturar e sinalizar em tempo real qualquer falha silenciosa de automação, IA, API HTTP 4xx/5xx, respostas HTTP 200 { ok: false }, bloqueios PostgREST/RLS, timeouts de rede ou quedas XMPP Baileys nos nós PROD-C e ALFA-A — alertando visualmente com farol pulsante mesmo quando a gaveta está fechada.',
          whereToAccess: [
            '1. Em qualquer tela autenticada do ChatBoot, localize o botão flutuante do Terminal/Alerta no canto inferior direito ("Abrir Antigravity DevLogger 360°")',
            '2. Mesmo com a gaveta fechada, o barramento monitora PROD-C e ALFA-A em segundo plano e acende o contador âmbar/vermelho pulsante ao detectar qualquer erro real',
            '3. Ao abrir o Cockpit DevLogger 360°, navegue entre Console 360°, Transações GastroFood e Saúde & Varredura Preventiva (ou acesse /settings/logs para histórico consolidado)'
          ],
          howToTest: [
            '1. Clique no ícone flutuante do DevLogger 360° no canto inferior direito da tela para abrir o novo Cockpit enxuto.',
            '2. Na faixa superior de ações rápidas, clique em "Sincronizar Nós" e em "Varredura Preventiva" para inspecionar instantaneamente a saúde de PROD-C, ALFA-A, Store/WSS e PostgREST.',
            '3. Feche a gaveta e observe que novas falhas de API, RLS ou automação disparam o badge numérico de alerta no botão flutuante em tempo real, com cópia de diagnóstico formatado em 1 clique.'
          ],
          uiSnapshot: {
            screenTitle: 'Cockpit Global: Antigravity DevLogger 360° (PROD-C & ALFA-A)',
            contextElements: ['🖥️ Server SSE', '🔄 Sincronizar Nós', '🔍 Check Store/WSS'],
            targetButtonLabel: '🛡️ Varredura Preventiva • DevLogger 360° 👆 Clique Aqui',
            targetButtonPosition:
              'Botão flutuante no canto inferior direito da tela e barra de ações rápidas do Cockpit DevLogger 360°',
            visualPreviewVariant: 'hub-account-limits'
          },
          quickAction: {
            label: 'Abrir Logs de Operação & Telemetria (/settings/logs)',
            route: '/settings/logs'
          }
        }
      },
      {
        id: 'v9-0-1-shielded-business-profile-save-account-badge',
        category: 'features',
        tag: 'NOVIDADE',
        badgeColor: 'bg-cyan-500/20 text-cyan-300 border-cyan-500/30',
        title:
          'Salvamento Blindado de Dados Comerciais & Identificação WhatsApp Business vs WhatsApp Pessoal',
        description:
          'Na Central Baileys v7 e em Configurações da Empresa, salva os dados comerciais no banco do ChatBoot antes da sincronização XMPP, exibe selo claro do tipo de conta (WhatsApp Business vs WhatsApp Pessoal), elimina perda silenciosa de salvamento por RLS (PUT /api/v1/companies/:id/settings) e reporta diagnósticos claros em português.',
        guide: {
          moduleGroup: 'baileys-hub-business',
          moduleLabel: 'Central Baileys v7 ("🏪 Perfil Business") & Configurações da Empresa (/settings/account)',
          purpose:
            'Garantir que endereço, descrição comercial, e-mail, site e configurações da empresa nunca sejam perdidos por bloqueio silencioso de RLS ou rejeição XMPP em contas pessoais, identificando claramente se o número conectado é WhatsApp Business ou WhatsApp Pessoal.',
          whereToAccess: [
            '1. No topo do Chat ao Vivo (/chat) ou em Conexões (/instances), clique no botão "⚡ Baileys v7" e abra a 2ª aba "🏪 Perfil Business"',
            '2. Confira no topo da aba o selo automático de identificação da conta conectada ("WhatsApp Business" ou "WhatsApp Pessoal")',
            '3. Para dados cadastrais gerais da empresa, acesse também Menu Lateral ➔ Configurações ➔ Conta / Empresa (/settings/account)'
          ],
          howToTest: [
            '1. Clique em "Abrir Aba Perfil Business na Central Baileys v7" abaixo (ou acesse /settings/account).',
            '2. Verifique o selo indicando se a instância ativa é WhatsApp Business ou WhatsApp Pessoal.',
            '3. Altere Descrição, Endereço, E-mail ou Site e clique em "💾 Salvar Perfil Comercial": os dados são persistidos imediatamente no banco via rota autenticada PUT /api/v1/companies/:id/settings e sincronizados via XMPP com retorno claro em português.'
          ],
          uiSnapshot: {
            screenTitle: 'Modal: Central Baileys v7 ➔ Aba "🏪 Perfil Business" & /settings/account',
            contextElements: ['🏷️ Selo WhatsApp Business / Pessoal', '🏪 Perfil Business', '🏢 Config. Empresa'],
            targetButtonLabel: '💾 Salvar Perfil Comercial Blindado 👆 Clique Aqui',
            targetButtonPosition:
              'Aba "🏪 Perfil Business" dentro da Central Baileys v7 e botão Salvar em /settings/account',
            visualPreviewVariant: 'hub-business-profile'
          },
          quickAction: {
            label: 'Abrir Aba Perfil Business na Central Baileys v7',
            openBaileysHubTab: 'business'
          }
        }
      },
      {
        id: 'v9-0-1-multi-tenant-auth-guard-redaction-anti-ssrf',
        category: 'improvements',
        tag: 'MELHORIA',
        badgeColor: 'bg-sky-500/20 text-sky-300 border-sky-500/30',
        title:
          'Blindagem de Autenticação Multi-Tenant, Redação de Segredos e Anti-SSRF no API Gateway',
        description:
          'Separação estrita entre credencial da empresa (x-api-key) e chave de instância (apikey) em auth-guard.js e engineAuthHeaders.ts com backfill automático de global_api_key por tenant, mascaramento de segredos em logs e proteção Anti-SSRF no gateway.'
      },
      {
        id: 'v9-0-1-realtime-tenant-labels-overnight-hours-824-tests',
        category: 'improvements',
        tag: 'MELHORIA',
        badgeColor: 'bg-sky-500/20 text-sky-300 border-sky-500/30',
        title:
          'Isolamento Realtime de tenant_labels, Virada da Madrugada em Horários de Categorias GastroFood e 100% das 129 Suítes de Testes (824/824 testes) Aprovadas',
        description:
          'Filtra eventos Realtime de tenant_labels estritamente por empresa ativa, suporta janelas de horário que cruzam a meia-noite (virada da madrugada) nas categorias do cardápio GastroFood e valida toda a plataforma com 129/129 suítes e 824/824 testes automatizados aprovados.'
      },
      {
        id: 'v9-0-1-crm-copilot-history-message-type-transcription-fix',
        category: 'fixes',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-rose-500/20 text-rose-300 border-rose-500/30',
        title:
          'Correção de Leitura de Histórico (message_type / transcription) no Copiloto CRM para Lançamento de Pedidos e Resumos',
        description:
          'Corrige a leitura de mensagens multimídia, tipos de mensagem (message_type) e transcrições de áudio (transcription) no Copiloto CRM, restaurando a extração fiel do contexto da conversa para montagem de pedidos e geração de resumos inteligentes.'
      },
      {
        id: 'v9-0-1-chat-tickets-resolved-status-orphan-cleanup',
        category: 'fixes',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-rose-500/20 text-rose-300 border-rose-500/30',
        title:
          "Alinhamento de Status 'resolved' em chat_tickets na Auto-Resolução & Limpeza Automática de Tickets Órfãos",
        description:
          "Unifica a gravação e filtragem do status 'resolved' na tabela chat_tickets durante o fechamento automático e higieniza tickets órfãos sem conversa ativa correspondente para manter a contagem da fila sempre exata."
      },
      {
        id: 'v9-0-1-baileys-v7-forbidden-error-outbox-base64-fix',
        category: 'fixes',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-rose-500/20 text-rose-300 border-rose-500/30',
        title:
          'Correção do Erro ⚠️ forbidden Invisível na Central Baileys v7 & Decodificação data:image/...;base64 no Outbox',
        description:
          'Traduz e trata respostas XMPP forbidden na Central Baileys v7 sem travar a interface ou descartar dados locais, além de decodificar payloads data:image/...;base64 em Buffer binário puro antes do despacho de mídia pelo Outbox.'
      }
    ]
  },
  {
    version: '9.0.0',
    date: '20/12/2026',
    summary:
      'Motor Inteligente de Auto-Resolução de Tickets (Tela Clean / Inbox Zero — Fim de Assunto + Inatividade 15 min), Tela & Modal SaaS Multi-Tenant de Configuração (/settings/ticket-auto-resolve), Firewall de 8 Travas Anti-Perda de Cliente, Sincronização Realtime <100ms e Correções de Tags Internas e Fechamento Atômico CAS / Servidor v8.7.2 (v9.0.0)',
    notes: [
      {
        id: 'v9-0-0-intelligent-ticket-auto-resolve-engine',
        category: 'features',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
        title:
          'Motor Inteligente de Auto-Resolução de Tickets (Tela Clean / Inbox Zero) — Fim de Assunto + Inatividade (15 min)',
        description:
          'Resolve conversas automaticamente ao detectar encerramento natural de assunto (despedidas, agradecimentos, figurinhas finais, aviso de loja fechada confirmado, pedido concluído pelo PDV) e após 15 minutos (ou tempo configurado) sem retorno do cliente após nossa resposta, reabrindo na hora se o cliente voltar a falar.',
        guide: {
          moduleGroup: 'chat-header',
          moduleLabel: 'Chat ao Vivo (/chat) • Motor Inteligente Tela Clean / Inbox Zero',
          purpose:
            'Manter a fila de atendimento sempre limpa (Inbox Zero) encerrando automaticamente conversas cujo assunto já terminou ou que ficaram 15 minutos sem retorno após nossa resposta, garantindo reabertura instantânea caso o cliente envie qualquer nova mensagem.',
          whereToAccess: [
            '1. Menu Lateral Esquerdo ➔ Conversas (/chat) ➔ Ative a pílula "[ 🎫 Tickets ]" na barra de filtros para focar apenas nos atendimentos abertos',
            '2. Automático em segundo plano: conversas concluídas por fim de assunto, entrega finalizada no PDV ou inatividade pós-resposta são movidas automaticamente para "Resolvidas"',
            '3. Para ajustar regras ou tempos: clique no botão "[ ⋮ ]" acoplado à pílula "[ 🎫 Tickets ]" ou acesse /settings/ticket-auto-resolve'
          ],
          howToTest: [
            '1. No Chat ao Vivo (/chat) com Modo Ticket ativo, responda a uma conversa de teste e envie pelo celular do cliente um encerramento como "Obrigado, valeu!" (ou aguarde os 15 min de inatividade pós-resposta).',
            '2. Verifique que o ticket é resolvido automaticamente e sai da fila aberta sem precisar clicar manualmente em Resolver.',
            '3. Envie uma nova mensagem pelo WhatsApp do cliente e confirme que o ticket reabre imediatamente no topo da fila ativa.'
          ],
          uiSnapshot: {
            screenTitle: 'Tela: Chat ao Vivo (/chat) ➔ Barra de Filtros Modo Ticket (Inbox Zero)',
            contextElements: ['💬 Todas', '⏳ Não Lidas', '✅ Resolvidas'],
            targetButtonLabel: '🎫 Tickets • Auto-Resolução Ativa 👆 Clique Aqui',
            targetButtonPosition:
              'Barra superior da lista lateral de conversas em /chat (pílula Modo Ticket com botão lateral ⋮)',
            visualPreviewVariant: 'chat-header-modify'
          },
          quickAction: {
            label: 'Ir para o Chat ao Vivo (/chat)',
            route: '/chat',
            chatAction: 'highlight-header'
          }
        }
      },
      {
        id: 'v9-0-0-multi-tenant-ticket-auto-resolve-config-ui',
        category: 'features',
        tag: 'NOVIDADE',
        badgeColor: 'bg-cyan-500/20 text-cyan-300 border-cyan-500/30',
        title:
          'Tela & Modal SaaS Multi-Tenant de Configuração de Auto-Resolução ([ 🎫 Tickets | ⋮ ] & /settings/ticket-auto-resolve)',
        description:
          'Permite a cada empresa configurar perfis prontos por segmento (Delivery 15 min, Comercial/B2B 60 min, Apenas Fim de Assunto, Personalizado), regras específicas por caixa WhatsApp (inbox_overrides) e botão "🧹 Verificar e Limpar Conversas Elegíveis Agora" com preview ao vivo.',
        guide: {
          moduleGroup: 'system',
          moduleLabel: 'Configurações SaaS • Auto-Resolução Multi-Tenant (/settings/ticket-auto-resolve)',
          purpose:
            'Dar autonomia total para cada empresa (tenant) personalizar os gatilhos e tempos de auto-resolução conforme seu segmento e por instância WhatsApp individual, além de limpar conversas antigas acumuladas com pré-visualização segura em 1 clique.',
          whereToAccess: [
            '1. Atalho Rápido no Chat (/chat): clique no botão "[ ⋮ ]" acoplado à direita da pílula "[ 🎫 Tickets ]" para abrir o Modal Rápido de Configuração',
            '2. Página Completa: Menu Lateral Esquerdo ➔ Auto-Resolução (/settings/ticket-auto-resolve)',
            '3. No painel de configuração, utilize as abas de Perfis por Segmento, Regras por Caixa WhatsApp e Limpeza Imediata com Preview'
          ],
          howToTest: [
            '1. Clique no botão "[ ⋮ ]" ao lado de "[ 🎫 Tickets ]" em /chat ou acesse diretamente /settings/ticket-auto-resolve.',
            '2. Escolha um perfil de segmento ("Delivery 15 min", "Comercial/B2B 60 min", "Apenas Fim de Assunto" ou "Personalizado"), personalize regras por caixa WhatsApp (inbox_overrides) se desejar e clique em Salvar.',
            '3. Clique em "🧹 Verificar e Limpar Conversas Elegíveis Agora" para visualizar o preview ao vivo dos atendimentos elegíveis e executar a limpeza imediata.'
          ],
          uiSnapshot: {
            screenTitle: 'Tela: Auto-Resolução de Tickets (/settings/ticket-auto-resolve) & Modal [ 🎫 Tickets | ⋮ ]',
            contextElements: ['🍔 Delivery 15 min', '🏢 Comercial/B2B 60 min', '📱 Regras por Caixa WhatsApp'],
            targetButtonLabel: '🧹 Verificar e Limpar Conversas Elegíveis Agora 👆 Clique Aqui',
            targetButtonPosition:
              'Card de higienização sob demanda com preview ao vivo em /settings/ticket-auto-resolve e no modal rápido [ 🎫 Tickets | ⋮ ]',
            visualPreviewVariant: 'hub-account-limits'
          },
          quickAction: {
            label: 'Abrir Configuração de Auto-Resolução',
            route: '/settings/ticket-auto-resolve'
          }
        }
      },
      {
        id: 'v9-0-0-eight-safety-locks-anti-customer-loss-firewall',
        category: 'improvements',
        tag: 'MELHORIA',
        badgeColor: 'bg-sky-500/20 text-sky-300 border-sky-500/30',
        title:
          'Firewall de 8 Travas de Segurança Anti-Perda de Cliente',
        description:
          'Jamais fecha conversas onde o cliente falou por último sem resposta, protegendo também atendimentos aguardando humano, comprovante Pix pendente (35 min), Ponte GPS Motoboy ↔ Cliente ativa, pedidos com pendência operacional e ocorrências pós-entrega.'
      },
      {
        id: 'v9-0-0-realtime-sync-passive-right-pane-auto-clear',
        category: 'improvements',
        tag: 'MELHORIA',
        badgeColor: 'bg-sky-500/20 text-sky-300 border-sky-500/30',
        title:
          'Sincronização Realtime <100ms & Limpeza Automática do Painel Direito em Monitores Passivos (Modo Ticket)',
        description:
          'Remove o ticket resolvido instantaneamente em todos os computadores abertos via sincronização Realtime sub-100ms e limpa automaticamente o painel direito em monitores passivos no Modo Ticket sem apagar rascunhos que um operador esteja digitando.'
      },
      {
        id: 'v9-0-0-internal-completion-tags-leak-shield',
        category: 'fixes',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-rose-500/20 text-rose-300 border-rose-500/30',
        title:
          'Blindagem contra Vazamento de Tags Internas de Conclusão em Todas as Rotas de Envio e Copiloto CRM',
        description:
          'Intercepta e remove marcadores internos de conclusão (como [[TICKET_CONCLUIDO]]) em todas as rotas de envio do motor WhatsApp, fluxos de IA e respostas do Copiloto CRM, garantindo que nenhum comando técnico chegue ao celular do cliente.'
      },
      {
        id: 'v9-0-0-atomic-cas-ticket-close-postgrest-safe',
        category: 'fixes',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-rose-500/20 text-rose-300 border-rose-500/30',
        title:
          'Fechamento Atômico Seguro (CAS) entre conversations e chat_tickets sem Colunas Inválidas PostgREST',
        description:
          'Executa transição atômica Compare-And-Swap sincronizada entre conversations e chat_tickets validando que nenhuma mensagem nova entrou durante o fechamento e eliminando referências a colunas inexistentes nas chamadas PostgREST.'
      }
    ]
  },
  {
    version: '8.9.9',
    date: '20/12/2026',
    summary:
      'Ponte Bidirecional Automática Motoboy ↔ Luna IA ↔ Cliente (Texto, Áudio e Pino GPS), Badges Ao Vivo de Etapa do Pedido PDV/KDS/Totem no ChatDashboard, Detecção Automática de Motoboys em Turno & Modo Luna Logística, Autoatendimento de Status & Pós-Entrega e Correções de Pino GPS e Ecos KDS / Servidor v8.7.1 (v8.9.9)',
    notes: [
      {
        id: 'v8-9-9-motoboy-luna-customer-gps-bridge',
        category: 'features',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
        title:
          'Ponte Bidirecional Automática Motoboy ↔ Luna IA ↔ Cliente (Texto, Áudio e Pino GPS)',
        description:
          'Quando o entregador relata dificuldade de endereço, número ou interfone na rua (por texto ou áudio), a Luna IA identifica automaticamente a entrega ativa na bag (com desambiguação inteligente em caso de dobradinha com 2+ pedidos), solicita ponto de referência ou localização em tempo real ao cliente e repassa instantaneamente a resposta — texto, áudio transcrito e pino GPS nativo do WhatsApp + link Google Maps — direto para o motoboy.',
        guide: {
          moduleGroup: 'chat-bubble',
          moduleLabel: 'Logística Inteligente • Ponte Motoboy ↔ Luna IA ↔ Cliente (/chat)',
          purpose:
            'Eliminar atrasos e devoluções de pedidos na rua conectando entregador e cliente em segundos via Luna IA, sem precisar que o operador do caixa pare o atendimento para intermediar ligações, áudios ou localização GPS.',
          whereToAccess: [
            '1. Automático no WhatsApp: assim que o pedido sai para entrega no PDV/KDS DataDivas, a Luna vincula o pedido e o cliente à bag ativa do motoboy',
            '2. No Chat ao Vivo (/chat): abra a conversa do entregador ou do cliente para acompanhar a mediação em tempo real e o badge vermelho pulsante "🚨 Motoboy aguardando cliente"',
            '3. Ao receber localização do cliente, o balão GPS exibe os botões "Abrir no Google Maps" e "Copiar GPS" e encaminha o pino nativo ao WhatsApp do entregador'
          ],
          howToTest: [
            '1. Com um pedido despachado para um entregador em turno, envie do WhatsApp do motoboy: "Tô na rua do pedido mas ninguém atende o interfone" (texto ou áudio).',
            '2. Verifique que a Luna confirma ao motoboy, aciona imediatamente o cliente no WhatsApp pedindo referência ou localização atual e ativa o alerta "🚨 Motoboy aguardando cliente" no /chat.',
            '3. Responda pelo WhatsApp do cliente com texto, áudio ou compartilhando o Pino de Localização GPS e confirme que o entregador recebe tudo na hora em seu WhatsApp.'
          ],
          uiSnapshot: {
            screenTitle: 'Tela: Chat ao Vivo (/chat) ➔ Balão de Localização GPS & Ponte Motoboy',
            contextElements: ['🚨 Motoboy aguardando cliente', '🛵 Em Rota • Entregador', '📋 Copiar GPS'],
            targetButtonLabel: '📍 Abrir no Google Maps 👆 Clique Aqui',
            targetButtonPosition:
              'Card interativo dentro do balão de localização GPS enviada pelo cliente e badge de alerta no topo da conversa em /chat',
            visualPreviewVariant: 'chat-order-cart'
          },
          quickAction: {
            label: 'Ir para o Chat ao Vivo (/chat)',
            route: '/chat',
            chatAction: 'highlight-header'
          }
        }
      },
      {
        id: 'v8-9-9-live-order-lifecycle-badges',
        category: 'features',
        tag: 'NOVIDADE',
        badgeColor: 'bg-cyan-500/20 text-cyan-300 border-cyan-500/30',
        title:
          'Badges Ao Vivo de Etapa do Pedido PDV / KDS / Totem (OrderLifecycleBadge) no ChatDashboard',
        description:
          'Pílulas visuais dinâmicas em tempo real tanto na lista lateral de conversas quanto no cabeçalho superior do chat aberto ("🍳 Preparo #14453", "📦 Pronto Senha #5", "🛵 Em Rota • Entregador", "🚨 Motoboy aguardando cliente", "✅ Entregue"), acompanhadas de card flutuante de detalhes operacionais (modalidade Delivery/Retirada/Salão, entregador vinculado, tempo na etapa e SLA).',
        guide: {
          moduleGroup: 'chat-header',
          moduleLabel: 'Chat ao Vivo (/chat) • Lista Lateral & Cabeçalho da Conversa',
          purpose:
            'Dar visibilidade operacional instantânea à equipe de atendimento sobre em qual etapa exata da cozinha, balcão/totem ou entrega está o pedido de cada cliente ou a bag de cada motoboy, sem precisar alternar para a tela do PDV.',
          whereToAccess: [
            '1. Menu Lateral Esquerdo ➔ Conversas (/chat)',
            '2. Na coluna esquerda de conversas: observe a pílula colorida ao vivo em cada card de cliente com pedido ativo ou entregador em rota',
            '3. No Cabeçalho Superior da conversa aberta: passe o mouse ou clique na pílula de etapa do pedido para abrir o Card Operacional Completo (React Portal)'
          ],
          howToTest: [
            '1. Abra /chat e localize uma conversa com notificação recente do PDV/KDS DataDivas ou Totem (Preparo, Pronto, Saiu para Entrega ou Entregue).',
            '2. Confira a pílula compacta na lista lateral (ex: "🍳 Preparo #14453", "📦 Pronto Senha #5" ou "🛵 Em Rota").',
            '3. Abra a conversa e clique na pílula de status no cabeçalho superior para inspecionar o card com nº do pedido/senha, entregador, horário e tempo decorrido.'
          ],
          uiSnapshot: {
            screenTitle: 'Tela: Chat ao Vivo (/chat) ➔ Cabeçalho Superior & Lista de Conversas',
            contextElements: ['🍳 Preparo #14453', '📦 Pronto Senha #5', '✅ Entregue'],
            targetButtonLabel: '🛵 Em Rota • Ver Detalhes do Pedido 👆 Clique Aqui',
            targetButtonPosition:
              'Pílula interativa ao lado do nome do contato no cabeçalho superior da conversa e nos cards da barra lateral em /chat',
            visualPreviewVariant: 'chat-header-modify'
          },
          quickAction: {
            label: 'Ver Badges Ao Vivo no Chat (/chat)',
            route: '/chat',
            chatAction: 'highlight-header'
          }
        }
      },
      {
        id: 'v8-9-9-auto-courier-roster-luna-logistica',
        category: 'features',
        tag: 'NOVIDADE',
        badgeColor: 'bg-indigo-500/20 text-indigo-300 border-indigo-500/30',
        title:
          'Detecção Automática de Motoboys em Turno (🛵 Entregador) & Modo Luna Logística',
        description:
          'Reconhece automaticamente os entregadores da loja assim que recebem o disparo "Pedido X aguardando retirada!" do KDS DataDivas, aplica a etiqueta visual "🛵 Entregador" no CRM/Chat, bloqueia o envio acidental de cardápios ou fluxos de venda para motoboys em turno (inclusive nos fallbacks de contingência) e diferencia recados internos do caixa de ocorrências reais de entrega na rua.',
        guide: {
          moduleGroup: 'baileys-hub-crm',
          moduleLabel: 'Chat ao Vivo (/chat) • Gestão Automática de Entregadores & Luna Logística',
          purpose:
            'Impedir que a IA de vendas trate o motoboy da casa como cliente comum enviando saudação comercial e link de cardápio, ativando automaticamente um assistente logístico dedicado às entregas em andamento.',
          whereToAccess: [
            '1. Ativação 100% automática quando o KDS envia "Pedido X aguardando retirada!" para o WhatsApp do entregador',
            '2. Menu Lateral Esquerdo ➔ Conversas (/chat): identifique rapidamente os motoboys em turno pelo badge azul/índigo "🛵 Entregador" e a contagem de entregas ativas na bag',
            '3. Para gerenciar etiquetas manualmente se desejar: Topo do Chat (/chat) ➔ Botão "⚡ Baileys v7" ou menu de etiquetas da conversa'
          ],
          howToTest: [
            '1. Após o KDS disparar um aviso "Pedido N aguardando retirada!" para um motoboy, localize a conversa dele em /chat e confirme o selo automático "🛵 Entregador".',
            '2. Envie uma mensagem do WhatsApp do entregador sobre a entrega: confirme que a Luna responde em Modo Logística (sem enviar cardápio digital nem saudação de vendas).',
            '3. Verifique no card de status do entregador no topo da conversa os pedidos atualmente vinculados à bag dele.'
          ],
          uiSnapshot: {
            screenTitle: 'Tela: Chat ao Vivo (/chat) ➔ Identificação Automática de Motoboy em Turno',
            contextElements: ['🛵 Bag Ativa (1-2 Pedidos)', '🛡️ Bloqueio de Cardápio', '🤖 Luna Logística'],
            targetButtonLabel: '🛵 Entregador (Em Turno) 👆 Clique Aqui',
            targetButtonPosition:
              'Selo automático exibido no card da conversa na barra lateral e no cabeçalho superior do entregador em /chat',
            visualPreviewVariant: 'hub-labels-crm'
          },
          quickAction: {
            label: 'Ver Conversas & Entregadores (/chat)',
            route: '/chat',
            chatAction: 'highlight-header'
          }
        }
      },
      {
        id: 'v8-9-9-smart-order-status-post-delivery',
        category: 'improvements',
        tag: 'MELHORIA',
        badgeColor: 'bg-sky-500/20 text-sky-300 border-sky-500/30',
        title:
          'Autoatendimento Inteligente de Status do Pedido & Pós-Entrega',
        description:
          'Responde em tempo real perguntas como "Cadê meu pedido?", "Minha senha 5 tá pronta?", quem é o entregador e a previsão atualizada (ETA), evita promessas indevidas de alteração de itens/endereço após a saída do motoboy e registra alerta prioritário na Anotação CRM quando o cliente relata item faltando, trocado ou problema pós-entrega.'
      },
      {
        id: 'v8-9-9-seven-datadivas-kds-totem-templates',
        category: 'improvements',
        tag: 'MELHORIA',
        badgeColor: 'bg-sky-500/20 text-sky-300 border-sky-500/30',
        title:
          'Reconhecimento Completo dos 7 Templates DataDivas / GastroFood / KDS / Totem',
        description:
          'Motor unificado de leitura das mensagens automáticas operacionais do ecossistema DataDivas/GastroFood, incluindo confirmação de preparo ("✨ SEU PEDIDO ESTÁ SENDO PREPARADO! ✨"), pedido pronto para retirada/salão com Totem ("Senha N°"), aviso ao motoboy ("Pedido X aguardando retirada!"), saída para entrega com nome do entregador e confirmação de entrega concluída.'
      },
      {
        id: 'v8-9-9-pdv-kds-false-ai-pause-shield',
        category: 'fixes',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-rose-500/20 text-rose-300 border-rose-500/30',
        title:
          'Blindagem contra Falsa Pausa da IA por Automações do PDV/KDS',
        description:
          'Evita que mensagens automáticas fromMe: true disparadas por integrações PDV/KDS em aparelhos conectados ou ecos tardios de sincronização atualizem indevidamente o marcador de intervenção humana e pausem o robô Luna IA.'
      },
      {
        id: 'v8-9-9-whatsapp-gps-location-bubble-coordinates',
        category: 'fixes',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-rose-500/20 text-rose-300 border-rose-500/30',
        title:
          'Correção de Coordenadas nos Balões de Localização GPS (locationMessage e liveLocationMessage)',
        description:
          'Extrai e preserva latitude/longitude exatas tanto de pinos fixos (locationMessage) quanto de localização em tempo real (liveLocationMessage), garantindo que os botões "Abrir no Google Maps" e "Copiar GPS" no ChatDashboard abram o ponto exato enviado pelo cliente.'
      },
      {
        id: 'v8-9-9-datadivas-bold-colon-dispatch-parser',
        category: 'fixes',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-rose-500/20 text-rose-300 border-rose-500/30',
        title:
          'Correção de Parsing *Pedido N°:* e *Nome:* com Dois-Pontos Dentro de Asteriscos nas Saídas de Entrega DataDivas',
        description:
          'Ajustada a expressão regular de captura dos templates de despacho do DataDivas quando os dois-pontos ficam dentro da formatação em negrito do WhatsApp (*Pedido N°:* e *Nome:*), garantindo vínculo 100% preciso do número do pedido e do nome do entregador.'
      }
    ]
  },
  {
    version: '8.9.8',
    date: '20/12/2026',
    summary:
      'Link Público Pix em 1 Toque (/pix/:code) com Abertura de Banco Android e QR Code, Política Zero-CPF (LGPD), Guardião Automático de Fechamento da Cozinha (2 Camadas), Comando Direto ao Cliente via Copiloto CRM (NOTIFY_CUSTOMER), Deduplicação Multi-Conta DataDivas PDV e Correção do Banner de Busca / Servidor v8.7.0 (v8.9.8)',
    notes: [
      {
        id: 'v8-9-8-public-one-click-pix-checkout',
        category: 'features',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
        title:
          'Link Público de Pagamento Pix em 1 Toque (/pix/:code) + Abrir Aplicativo do Banco (Android) & QR Code',
        description:
          'Página fintech dedicada sem login (/pix/:code) enviada automaticamente junto com a cobrança Pix no WhatsApp: permite copiar o código EMV validado por CRC16 em 1 toque, abrir diretamente os 10 principais bancos no Android (Nubank, Itaú, Bradesco, Santander, Banco do Brasil, Inter, PicPay, Mercado Pago, Caixa e C6 Bank), escanear QR Code na tela ou copiar a Chave Pix fallback configurada pela loja.',
        guide: {
          moduleGroup: 'chat-bubble',
          moduleLabel: 'Checkout Público Pix (/pix/:code) & Bolhas do Chat (/chat)',
          purpose:
            'Eliminar erros ao copiar códigos Pix longos no WhatsApp e acelerar a conversão do pagamento com página pública rápida sem login, cópia validada por CRC16 em 1 toque, atalho direto para o app do banco no Android, QR Code escaneável e contingência de Chave Pix da loja.',
          whereToAccess: [
            '1. Automático no WhatsApp do cliente: ao escolher Pix, a IA gera o pedido e envia o link curto /pix/:code junto com o código Copia e Cola',
            '2. No Chat ao Vivo (/chat): toda mensagem contendo código Pix EMV (000201...) exibe o bloco visual "Pix Copia e Cola" com botão de cópia em 1 clique',
            '3. Chave Pix Fallback opcional: Menu Lateral ➔ Robôs de IA (/bots) ➔ Editar Robô ➔ Seção GastroFood / Pagamento Pix'
          ],
          howToTest: [
            '1. Simule um pedido com pagamento via Pix no WhatsApp da loja (sem precisar informar CPF) e abra o link /pix/:code enviado pela IA.',
            '2. Clique em "Copiar Código Pix" para validar o feedback instantâneo "Copiado!" com integridade CRC16 verificada e confira o QR Code gerado na tela.',
            '3. Em um celular Android, toque em "Abrir aplicativo do banco" e escolha seu banco para ir direto ao pagamento.'
          ],
          uiSnapshot: {
            screenTitle: 'Tela: Pagamento Pix 1-Toque (/pix/:code) & Card Pix no Chat (/chat)',
            contextElements: ['📱 QR Code Pix', '🏦 Abrir App do Banco (10 Bancos)', '🔑 Chave Pix Fallback'],
            targetButtonLabel: '📋 Copiar Código Pix (1 Toque)',
            targetButtonPosition:
              'Botão principal esmeralda no topo da página pública /pix/:code e no bloco Pix Copia e Cola dentro da conversa em /chat',
            visualPreviewVariant: 'chat-order-cart'
          },
          quickAction: {
            label: 'Ir para o Chat ao Vivo (/chat)',
            route: '/chat',
            chatAction: 'highlight-header'
          }
        }
      },
      {
        id: 'v8-9-8-kitchen-closing-guard-two-layer',
        category: 'features',
        tag: 'NOVIDADE',
        badgeColor: 'bg-amber-500/20 text-amber-300 border-amber-500/30',
        title:
          'Guardião Automático de Fechamento Próximo da Cozinha (2 Camadas Multi-Tenant)',
        description:
          'Monitora automaticamente o horário real de encerramento de cada restaurante (GastroFood BnuHorarioAtendimento ou horarios_estrutura do Tenant em America/Sao_Paulo). Nos 30 minutos finais do turno, injeta aviso natural de fechamento próximo nas respostas da IA (Camada 1) e dispara um lembrete único de "última chamada" para pedidos em montagem parados (Camada 2) com 8 travas rígidas anti-spam.',
        guide: {
          moduleGroup: 'baileys-hub-business',
          moduleLabel: 'Motor Multi-Tenant de Horários • IA & Fechamento de Turno',
          purpose:
            'Evitar frustração de clientes montando carrinho nos minutos finais do expediente, avisando de forma educada sobre o horário limite da cozinha e enviando no máximo 1 lembrete seguro para quem deixou pedido pendente perto de fechar.',
          whereToAccess: [
            '1. Ativação 100% automática por empresa com base nos turnos ativos do GastroFood (BnuHorarioAtendimento) ou nos horários cadastrados da unidade',
            '2. Para consultar/ajustar horários comerciais no painel: Topo do Chat (/chat) ➔ Botão "⚡ Baileys v7" ➔ 2ª Aba "🏪 Perfil Business"',
            '3. No Chat ao Vivo (/chat), acompanhe os avisos automáticos nas conversas ativas durante os 30 minutos finais do expediente'
          ],
          howToTest: [
            '1. Nos 30 minutos anteriores ao fechamento do turno da loja, envie uma mensagem iniciando ou alterando um pedido no WhatsApp.',
            '2. Confirme que a IA responde normalmente e acrescenta o aviso amigável informando quantos minutos restam até o encerramento da cozinha.',
            '3. Caso o cliente pare no meio da montagem nos 25 a 5 minutos finais (sem pedido já confirmado e sem pausa humana), verifique o envio único do lembrete de última chamada.'
          ],
          uiSnapshot: {
            screenTitle: 'Tela: Chat ao Vivo (/chat) & Central Baileys v7 ➔ Horários de Atendimento',
            contextElements: ['🕒 Janela <= 30 min', '🛡️ 8 Travas Anti-Spam', '🏪 Turno Multi-Tenant'],
            targetButtonLabel: '⏰ Guardião de Fechamento Ativo',
            targetButtonPosition:
              'Atuação automática nas respostas da IA em /chat nos 30 minutos finais do turno configurado por restaurante',
            visualPreviewVariant: 'hub-business-profile'
          },
          quickAction: {
            label: 'Conferir Perfil & Horários no Hub',
            openBaileysHubTab: 'business'
          }
        }
      },
      {
        id: 'v8-9-8-crm-copilot-notify-customer',
        category: 'features',
        tag: 'NOVIDADE',
        badgeColor: 'bg-indigo-500/20 text-indigo-300 border-indigo-500/30',
        title:
          'Comando Direto ao Cliente via Copiloto na Anotação CRM (NOTIFY_CUSTOMER)',
        description:
          'Na aba interna "✏️ Anotação CRM", o operador agora pode pedir diretamente ao Copiloto Luna IA para avisar ou orientar o cliente no WhatsApp (ex: "avise o cliente que encerramos às 22:45 e pergunte se deseja fechar o pedido"). A Luna redige e envia a mensagem natural ao cliente mesmo quando a última mensagem da conversa já foi da IA, registrando confirmação auditável na nota interna sem vazar regras internas.',
        guide: {
          moduleGroup: 'chat-composer',
          moduleLabel: 'Chat ao Vivo • Aba Anotação CRM ➔ Copiloto Luna IA',
          purpose:
            'Permitir que o atendente comande a Luna IA por texto ou voz na Anotação CRM para enviar avisos operacionais personalizados ao cliente (fechamento próximo, item em falta, ajuste de entrega) mantendo o tom natural da assistente.',
          whereToAccess: [
            '1. Menu Lateral Esquerdo ➔ Conversas (/chat) ➔ Abra a conversa do cliente',
            '2. Na caixa de digitação inferior, selecione a aba amarela "✏️ Anotação CRM"',
            '3. Ative "🤖 Falar c/ Luna IA" (ou grave em "🎤 Áudio IA") e escreva o comando explícito (ex: "avise o cliente que a cozinha fecha às 22:45")'
          ],
          howToTest: [
            '1. Abra uma conversa de teste em /chat (mesmo que a última mensagem tenha sido enviada pela IA) e mude para a aba "✏️ Anotação CRM".',
            '2. Com "🤖 Falar c/ Luna IA" ativo, digite: "avise o cliente que hoje encerramos às 22:45 e pergunte se podemos confirmar o pedido" e envie.',
            '3. Verifique que a Luna enviou a mensagem polida ao WhatsApp do cliente e registrou o card interno de confirmação na Anotação CRM.'
          ],
          uiSnapshot: {
            screenTitle: 'Tela: Chat ao Vivo (/chat) ➔ Aba Interna "✏️ Anotação CRM"',
            contextElements: ['✏️ Anotação CRM', '🧠 Ensinar Regra (RAG)', '🧾 Lançar Pedido', '▶️ Continuar IA'],
            targetButtonLabel: '🤖 Falar c/ Luna IA (Avisar Cliente)',
            targetButtonPosition:
              'Barra superior do compositor de mensagens ao selecionar a aba "✏️ Anotação CRM" em /chat',
            visualPreviewVariant: 'chat-header-modify'
          },
          quickAction: {
            label: 'Abrir Chat (Testar Copiloto CRM)',
            route: '/chat',
            chatAction: 'highlight-composer'
          }
        }
      },
      {
        id: 'v8-9-8-zero-cpf-lgpd-policy',
        category: 'improvements',
        tag: 'MELHORIA',
        badgeColor: 'bg-sky-500/20 text-sky-300 border-sky-500/30',
        title:
          'Política Inviolável Zero-CPF (LGPD) em Todos os Fluxos de Pedido e Pix Online',
        description:
          'Geração imediata do pedido e da cobrança Pix Online no mesmo turno da escolha de pagamento sem jamais solicitar, validar ou persistir CPF do cliente no WhatsApp, no prompt da IA ou no payload do GastroFood, reduzindo atrito na venda e garantindo conformidade LGPD.'
      },
      {
        id: 'v8-9-8-datadivas-codigo-dedup-multi-account',
        category: 'improvements',
        tag: 'MELHORIA',
        badgeColor: 'bg-sky-500/20 text-sky-300 border-sky-500/30',
        title:
          'Vínculo Automático de Codigo (CdCliente) & Deduplicação Multi-Conta no DataDivas PDV',
        description:
          'Preserva e sincroniza automaticamente o código local do cliente no PDV (Codigo / CdCliente do BnuUsuario) no envio do pedido ao GastroFood e unifica o histórico quando o mesmo telefone possui múltiplos cadastros, garantindo que o cupom impresso na cozinha exiba a contagem real de pedidos do cliente.'
      },
      {
        id: 'v8-9-8-pix-chat-block-fallback-settings',
        category: 'improvements',
        tag: 'MELHORIA',
        badgeColor: 'bg-sky-500/20 text-sky-300 border-sky-500/30',
        title:
          'Bloco Visual Pix Copia e Cola no Chat + Campos Opcionais de Chave Pix Fallback nas Configurações',
        description:
          'Mensagens com código Pix EMV agora renderizam um card dedicado com fonte monoespaçada e cópia em 1 clique no ChatDashboard, acompanhado de novos campos opcionais nas configurações do robô (Tipo de Chave, Chave Pix, Recebedor e Cidade) para geração de Pix estático BCB e fallback na página pública /pix/:code.'
      },
      {
        id: 'v8-9-8-emv-pix-anti-corruption-shield',
        category: 'fixes',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-rose-500/20 text-rose-300 border-rose-500/30',
        title:
          'Blindagem Anti-Corrupção de Código Pix EMV (000201...) no Normalizador de Links',
        description:
          'Impede que o normalizador de URLs de saída injete indevidamente https:// dentro do domínio do PSP (ex: BCB.PIX / spi.psp.com) em payloads Pix EMV (000201...), preservando 100% do comprimento TLV e a assinatura CRC16 para aceitação imediata em todos os bancos.'
      },
      {
        id: 'v8-9-8-chat-search-sticky-banner-fix',
        category: 'fixes',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-rose-500/20 text-rose-300 border-rose-500/30',
        title:
          'Correção do Banner Preso "Mensagem encontrada em..." no ChatDashboard',
        description:
          'Elimina o reaparecimento indevido do banner azul de busca ao trocar de conversa com a pesquisa vazia, exclui logs internos de auditoria/sistema dos resultados de busca textual e garante fechamento definitivo ao clicar no ✕, em "Ver na conversa" ou pressionar Escape.'
      },
      {
        id: 'v8-9-8-crm-copilot-eligible-bots-crash-fix',
        category: 'fixes',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-rose-500/20 text-rose-300 border-rose-500/30',
        title:
          'Correção HTTP 500 "(eligibleBots || []).filter is not a function" no Copiloto CRM',
        description:
          'Corrigida a assinatura de chamada de selectTenantBotForInstance no controlador do Copiloto CRM (api.js) e adicionada guarda defensiva Array.isArray(eligibleBots), eliminando o erro HTTP 500 ao acionar a Luna IA em Anotação CRM.'
      }
    ]
  },
  {
    version: '8.9.7',
    date: '2026-12-19',
    summary:
      'Menu Flutuante de Avisos Sonoros 2.0 (Portal sem sobreposição + Bottom Sheet Mobile + Modo Claro/Escuro), Continuidade Inteligente de Contexto no Mesmo Dia Pós-Resolvido, Leitura de Mensagens Citadas do WhatsApp, Adiantamento para Consumo no Salão e Resiliência Anti-Silêncio contra Timeouts Transientes do Supabase / Servidor v8.6.8 (v8.9.7)',
    notes: [
      {
        id: 'v8-9-7-sound-menu-portal-bottom-sheet',
        category: 'improvements',
        tag: 'MELHORIA',
        badgeColor: 'bg-sky-500/20 text-sky-300 border-sky-500/30',
        title:
          'Menu Flutuante de Avisos Sonoros 2.0 (React Portal sem Sobreposição + Bottom Sheet Mobile + Modo Claro/Escuro)',
        description:
          'O painel do ícone "🔊" agora é renderizado em camada própria (React Portal) acima de toda a interface, sem ser cortado nem cobrir o menu lateral. No Desktop/Tablet ele se posiciona logo abaixo do botão e se reajusta ao rolar ou redimensionar a tela; no celular (abaixo de 640px) abre como Bottom Sheet com pílula de arraste e botão ✕. Funciona nos modos Claro e Escuro e fecha com a tecla Esc ou clicando fora.',
        guide: {
          moduleGroup: 'chat-header',
          moduleLabel: 'Chat ao Vivo • Topo da Lista de Conversas (Som Pessoal)',
          purpose:
            'Garantir que o operador consiga ajustar volume, potência (Alto/Turbo) e testar os 4 timbres de alerta em qualquer tamanho de tela, sem o menu ficar escondido atrás de outros elementos, cortado nas bordas ou ilegível no modo claro.',
          whereToAccess: [
            '1. Menu Lateral Esquerdo ➔ Conversas (/chat)',
            '2. No topo da coluna da lista de conversas (entre o selo PROD e o botão de tema ☀️), clique no ícone de som "🔊"',
            '3. No celular, o mesmo botão abre o painel deslizando de baixo para cima (Bottom Sheet)'
          ],
          howToTest: [
            '1. No Desktop, abra /chat e clique em "🔊": o painel deve aparecer logo abaixo do botão, inteiro na tela e sem cobrir o menu lateral.',
            '2. Role a página ou redimensione a janela: o painel acompanha o botão. Pressione Esc ou clique fora para fechar.',
            '3. No celular (ou DevTools < 640px), toque em "🔊": o painel abre como Bottom Sheet com pílula e botão ✕. Alterne o tema ☀️/🌙 e confirme a legibilidade nos dois modos.'
          ],
          uiSnapshot: {
            screenTitle: 'Tela: Chat ao Vivo (/chat) ➔ Barra Superior da Lista de Conversas',
            contextElements: ['🟢 PROD', '☀️ Tema', '⋮ Mais Opções'],
            targetButtonLabel: '🔊 Som Pessoal 👆 Clique Aqui',
            targetButtonPosition:
              'Barra superior direita da coluna de conversas, entre o selo PROD e o botão de Tema (☀️)',
            visualPreviewVariant: 'chat-header-modify'
          },
          quickAction: {
            label: 'Ir para o Chat ao Vivo (Abrir Menu de Som)',
            route: '/chat',
            chatAction: 'highlight-header'
          }
        }
      },
      {
        id: 'v8-9-7-same-day-continuity-quoted-replies',
        category: 'improvements',
        tag: 'MELHORIA',
        badgeColor: 'bg-indigo-500/20 text-indigo-300 border-indigo-500/30',
        title:
          'Continuidade Inteligente de Contexto no Mesmo Dia Pós-Resolvido, Leitura de Mensagens Citadas (Quote/Reply WhatsApp) e Adiantamento para Consumo no Salão',
        description:
          'A IA agora mantém o contexto quando o cliente volta no mesmo dia após o atendimento ser marcado como "Resolvido" (o corte de sessão só ocorre em outro dia ou após mais de 6h). Mensagens respondidas/citadas no WhatsApp (inclusive em mídia, temporárias e visualização única) passam a ser lidas pela IA no histórico, no roteador e no RAG. Também foi adicionado o fluxo de pedido adiantado para consumo no salão, sem solicitar endereço nem cobrar taxa de entrega, priorizando os pedidos já registrados no dia.'
      },
      {
        id: 'v8-9-7-transient-supabase-anti-silence',
        category: 'fixes',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-rose-500/20 text-rose-300 border-rose-500/30',
        title:
          'Resiliência Anti-Silêncio contra Timeouts Transientes do Supabase (Retry Idempotente + Reagendamento Automático do Lote da IA)',
        description:
          'Timeouts de rede do banco (SUPABASE_FETCH_TIMEOUT) agora são repetidos automaticamente apenas em operações idempotentes (leituras, RPC e upsert), sem risco de gravação duplicada. Quando a validação de envio da IA falha por instabilidade transitória, o mesmo lote de mensagens do cliente é reagendado (4s, 10s, 25s) em vez de descartado, eliminando o silêncio da IA sem perda de mensagens. Pausas humanas confirmadas continuam sendo respeitadas imediatamente.'
      }
    ]
  },
  {
    version: '8.9.6',
    date: '2026-12-19',
    summary:
      'Avisos Sonoros Pessoais Multi-Eventos com Ganho Extra (Turbo +150%), Copiloto IA Multimodal em Anotação CRM (Texto/Imagem/Áudio -> RAG, Lançar Pedido & Retomar IA), Etiquetas Automáticas (Super Cliente & N Pedidos), Horários de Categorias GastroFood e Memória de Pedidos do Dia / Servidor v8.6.6 (v8.9.6)',
    notes: [
      {
        id: 'v8-9-6-personal-sound-boost-multi-events',
        category: 'features',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
        title:
          'Avisos Sonoros Pessoais Multi-Eventos com Ganho Extra (Alto +75% e Turbo +150%) Salvos por Login',
        description:
          'Novo sistema individual de alertas acústicos via Web Audio API com Compressor Dinâmico que permite aumentar o volume acima do padrão (até 250% sem distorção) ou silenciar em 1 clique exclusivamente no seu login, sem afetar outros usuários. Inclui 4 timbres distintos para reconhecer de ouvido mesmo trabalhando em outras telas: Novo Cliente na Fila, Cliente Já em Atendimento, Atenção Humana / Meus Tickets e Novo Pedido Confirmado.',
        guide: {
          moduleGroup: 'chat-header',
          moduleLabel: 'Chat ao Vivo • Topo da Lista de Conversas & Perfil do Agente',
          purpose:
            'Permitir que cada operador configure individualmente o volume com ganho extra (Turbo +150%) ou silencie os alertas apenas no seu login, identificando imediatamente pelo timbre se entrou um cliente novo, resposta de cliente já em atendimento, chamado humano ou novo pedido.',
          whereToAccess: [
            '1. Menu Lateral Esquerdo ➔ Conversas (/chat)',
            '2. No topo da coluna da lista de conversas (ao lado do selo PROD e do botão de tema ☀️), clique no ícone de som "🔊"',
            '3. Alternativa: Menu ⋮ ➔ Perfil do Agente ➔ Aba "Notificações"'
          ],
          howToTest: [
            '1. Clique no ícone "🔊" no topo da lista de conversas em /chat.',
            '2. Selecione a potência "Alto +75%" ou "Turbo +150%" e clique em "▶ Ouvir" em cada um dos 4 eventos (Novo Cliente, Em Atendimento, Atenção Humana e Novo Pedido).',
            '3. Teste também o botão "Som Ligado / Silenciado" para confirmar o controle instantâneo exclusivo do seu login.'
          ],
          uiSnapshot: {
            screenTitle: 'Tela: Chat ao Vivo (/chat) ➔ Barra Superior da Lista de Conversas',
            contextElements: ['🟢 PROD', '☀️ Tema', '⋮ Mais Opções'],
            targetButtonLabel: '🔊 Som Pessoal (MAX) 👆 Clique Aqui',
            targetButtonPosition:
              'Barra superior direita da coluna de conversas, exatamente entre o selo PROD e o botão de Tema (☀️)',
            visualPreviewVariant: 'chat-header-modify'
          },
          quickAction: {
            label: 'Ir para o Chat ao Vivo (Testar Sons)',
            route: '/chat',
            chatAction: 'highlight-header'
          }
        }
      },
      {
        id: 'v8-9-6-multimodal-crm-copilot-rag-orders',
        category: 'features',
        tag: 'NOVIDADE',
        badgeColor: 'bg-indigo-500/20 text-indigo-300 border-indigo-500/30',
        title:
          'Copiloto IA Multimodal em "✏️ Anotação CRM" (Texto, Print e Voz para Ensinar RAG, Lançar Pedido e Retomar Atendimento)',
        description:
          'Dentro da aba interna "✏️ Anotação CRM", o atendente agora conversa de forma 100% privada com a Luna IA por texto, imagem/print (Ctrl+V ou anexo) e áudio gravado na hora para: (1) alimentar regras da casa na Base RAG exclusiva do restaurante, (2) pedir para a IA lançar no GastroFood o pedido do histórico da conversa e (3) comandar a retomada imediata de atendimentos pausados.',
        guide: {
          moduleGroup: 'chat-composer',
          moduleLabel: 'Chat ao Vivo • Aba Anotação CRM ➔ Barra Copiloto Luna IA',
          purpose:
            'Permitir que o restaurante ensine regras operacionais por voz, print ou texto diretamente na Base RAG exclusiva da empresa, lance pedidos pendentes do histórico ou retome atendimentos pausados sem nunca enviar mensagens internas ao WhatsApp do cliente.',
          whereToAccess: [
            '1. Menu Lateral Esquerdo ➔ Conversas (/chat) ➔ Abra qualquer conversa',
            '2. Acima do campo de mensagem, clique na aba "✏️ Anotação CRM"',
            '3. Clique em "🤖 Falar c/ Luna IA" (ou nos atalhos rápidos "🧠 Ensinar Regra (RAG)", "🧾 Lançar Pedido da Conversa", "▶️ Continuar Atendimento" ou "🎤 Áudio IA")'
          ],
          howToTest: [
            '1. Abra uma conversa em /chat e selecione a aba "✏️ Anotação CRM".',
            '2. Clique em "🤖 Falar c/ Luna IA" (ou grave um áudio em "🎤 Áudio IA" explicando uma regra ou dúvida interna) e envie.',
            '3. Veja a resposta assinada por "🤖 Luna Copiloto IA" aparecer como card interno na Anotação CRM sem enviar nada ao cliente.'
          ],
          uiSnapshot: {
            screenTitle: 'Tela: Chat ao Vivo (/chat) ➔ Aba Anotação CRM',
            contextElements: ['✏️ Anotação CRM', '🧠 Ensinar Regra (RAG)', '🧾 Lançar Pedido', '🎤 Áudio IA'],
            targetButtonLabel: '🤖 Falar c/ Luna IA 👆 Clique Aqui',
            targetButtonPosition:
              'Barra superior interna da caixa de digitação ao selecionar a aba "✏️ Anotação CRM"',
            visualPreviewVariant: 'hub-labels-crm'
          },
          quickAction: {
            label: 'Abrir Chat (Ver Copiloto em Anotação CRM)',
            route: '/chat',
            chatAction: 'highlight-composer'
          }
        }
      },
      {
        id: 'v8-9-6-automatic-smart-contact-labels',
        category: 'features',
        tag: 'NOVIDADE',
        badgeColor: 'bg-amber-500/20 text-amber-300 border-amber-500/30',
        title:
          'Etiquetas Inteligentes Automáticas nos Contatos e Conversas (Super Cliente, N Pedidos, Cliente VIP, Alto Ticket e Delivery/Retirada)',
        description:
          'Classificação automática e evolutiva dos contatos e cards de conversa conforme os pedidos realizados via IA ou cupons do PDV ("⭐ Segue seu pedido ⭐"): aplica e atualiza "Super Cliente" (>2 pedidos), contagem exata ("1 Pedido", "2 Pedidos", ..., "N Pedidos"), "Cliente VIP" (>=10 pedidos), "Alto Ticket" (>= R$ 500) e "Delivery"/"Retirada", preservando 100% das etiquetas manuais e exibindo filtro dedicado na tela de Contatos.',
        guide: {
          moduleGroup: 'baileys-hub-crm',
          moduleLabel: 'Contatos (/contacts) & Lista de Conversas (/chat)',
          purpose:
            'Identificar instantaneamente a fidelidade, volume exato de pedidos e perfil de compra de cada cliente tanto na lista de conversas quanto na base de contatos, sem trabalho manual da equipe.',
          whereToAccess: [
            '1. Menu Lateral Esquerdo ➔ Conversas (/chat) para visualizar as pílulas coloridas nos cards de atendimento',
            '2. Menu Lateral Esquerdo ➔ Contatos (/contacts) ➔ Filtro "Todas Etiquetas & Grupos" para filtrar por Super Cliente, Cliente VIP ou quantidade de pedidos'
          ],
          howToTest: [
            '1. Acesse Menu Lateral ➔ Contatos (/contacts).',
            '2. Abra o filtro "Todas Etiquetas & Grupos" e selecione "🏷️ Super Cliente" (ou clique diretamente sobre a etiqueta de um contato).',
            '3. Confira os clientes listados com suas respectivas contagens de pedidos e etiquetas preservadas.'
          ],
          uiSnapshot: {
            screenTitle: 'Tela: Base de Contatos (/contacts) & Lista de Conversas (/chat)',
            contextElements: ['⭐ Super Cliente', 'teal 5 Pedidos', '💜 Cliente VIP'],
            targetButtonLabel: '🏷️ Filtro Todas Etiquetas & Grupos 👆 Clique Aqui',
            targetButtonPosition:
              'Barra de filtros superior da tela de Contatos (/contacts) e pílulas automáticas nos cards do Chat',
            visualPreviewVariant: 'hub-labels-crm'
          },
          quickAction: {
            label: 'Ver Contatos Etiquetados',
            route: '/contacts'
          }
        }
      },
      {
        id: 'v8-9-6-gastrofood-category-schedules-multi-tenant',
        category: 'improvements',
        tag: 'MELHORIA',
        badgeColor: 'bg-sky-500/20 text-sky-300 border-sky-500/30',
        title:
          'Sincronização Multi-Tenant em Tempo Real dos Horários e Pausas por Categoria do GastroFood',
        description:
          'A IA agora consulta dinamicamente os turnos por dia da semana de cada grupo/categoria cadastrados no GastroFood de cada restaurante (BnGrupo + ListaDisponibilidade + ValidateGroupsByDisponibility). Quando uma categoria encerra mais cedo que a loja (ex: Refeições até às 22h enquanto lanches seguem até 22h45), a IA informa o horário na primeira resposta e já sugere as categorias disponíveis, evitando montar pedidos bloqueados.',
      },
      {
        id: 'v8-9-6-same-day-ongoing-order-context-awareness',
        category: 'fixes',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-rose-500/20 text-rose-300 border-rose-500/30',
        title:
          'Consciência Completa de Pedidos Já Realizados no Dia (Cardápio Digital / PDV) Mesmo Após Ticket Resolvido',
        description:
          'Corrigida a perda de contexto quando o cliente fazia um pedido no Cardápio Digital (recebendo "⭐ Segue seu pedido ⭐"), o ticket era marcado como Resolvido e em seguida o cliente tirava uma dúvida sobre o prato pedido: a IA agora preserva integralmente a memória de todos os pedidos confirmados hoje e seus status (Em Preparo / Saiu para Entrega), respondendo sobre o pedido em andamento sem tentar montar ou vender novamente o mesmo item.',
      }
    ]
  },
  {
    version: '8.9.5',
    date: '2026-12-18',
    summary:
      'Paridade Estrita da Contagem de Tickets Multi-Computador (Bloqueio de Tickets Fantasmas de Automação PDV no Realtime + Auto-Cura Autoritativa de Conversas Abertas) (v8.9.5)',
    notes: [
      {
        id: 'v8-9-5-realtime-phantom-ticket-prevention',
        category: 'fixes',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-rose-500/20 text-rose-300 border-rose-500/30',
        title:
          'Bloqueio de Tickets Fantasmas em Mensagens de Automação PDV ("⭐ Segue seu pedido ⭐") no Realtime',
        description:
          'Corrigido o listener Realtime de novas mensagens para contatos antigos fora do lote inicial de 300 conversas em memória: agora o status real da conversa no Supabase (ex: resolved) é consultado antes de criar o card local, impedindo que notificações automáticas do PDV, mensagens de sistema ou sincronizações históricas abram tickets fantasmas apenas em computadores que já estavam com a tela aberta.',
      },
      {
        id: 'v8-9-5-authoritative-open-tickets-reconciliation',
        category: 'improvements',
        tag: 'MELHORIA',
        badgeColor: 'bg-sky-500/20 text-sky-300 border-sky-500/30',
        title:
          'Sincronismo Autoritativo & Auto-Cura Multi-Computador de Todos os Tickets em Andamento',
        description:
          'Carregamento integral de todas as conversas não resolvidas da empresa em todas as visões (incluindo "Todas as Caixas") com reconciliação automática de eventuais snapshots antigos no cache local (localStorage), garantindo que todos os computadores exibam exatamente a mesma quantidade e lista de tickets ativos.',
      }
    ]
  },
  {
    version: '8.9.4',
    date: '2026-12-18',
    summary:
      'Restauração & Blindagem do Realtime Multi-Computador (Publicação Postgres + Isolamento de Canais), Sincronismo Instantâneo de Instâncias e Refinamento TotemPriceFirewall / Servidor v8.6.5 (v8.9.4)',
    notes: [
      {
        id: 'v8-9-4-realtime-publication-and-channel-isolation',
        category: 'fixes',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-rose-500/20 text-rose-300 border-rose-500/30',
        title:
          'Restauração Total do Realtime de Mensagens, Conversas e Anotações CRM + Isolamento de Canais (Blast-Radius Zero)',
        description:
          'Adicionada a tabela public.contact_notes à publicação oficial supabase_realtime no PostgreSQL (que fazia o canal multiplexado fechar após a conexão) e isoladas as tabelas secundárias (contact_notes e appointments) em um canal auxiliar independente (realtime_aux_*) com auto-reconexão imediata em caso de fechamento inesperado do WebSocket.',
      },
      {
        id: 'v8-9-4-multi-computer-instance-sync',
        category: 'improvements',
        tag: 'MELHORIA',
        badgeColor: 'bg-sky-500/20 text-sky-300 border-sky-500/30',
        title:
          'Sincronização Instantânea Multi-Computador nas Telas de Instâncias, Caixas e Barra Lateral',
        description:
          'Qualquer alteração feita em uma instância em um computador (configurações, empresa vinculada, status, telefone, modo ticket, som ou perfil) agora reflete instantaneamente (<100ms) em todos os outros computadores com a tela aberta, incluindo visão global multi-empresa no painel de Instâncias.',
      },
      {
        id: 'v8-9-4-totem-firewall-shipping-sum-and-10x-grounding',
        category: 'fixes',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-amber-500/20 text-amber-300 border-amber-500/30',
        title:
          'Refinamento do TotemPriceFirewall (Soma Subtotal + Frete PAC/SEDEX e Formatação Markdown PIX) & Parcelamento 10x',
        description:
          'Autorizada automaticamente no ledger de preços do Totem Pro a soma exata entre subtotais validados ao vivo e opções de frete cotadas no mesmo turno (ex: R$ 1.790,00 + PAC R$ 215,52 = R$ 2.005,52), eliminados falsos-positivos de legenda em negrito ("PIX: **R$ 1.790,00**" / "PIX: à vista") mantendo o bloqueio estrito de chaves PIX estáticas e reconhecido o parcelamento oficial em até 10x.',
      }
    ]
  },
  {
    version: '8.9.3',
    date: '2026-12-18',
    summary:
      'Diagnóstico Interno da IA em Anotação CRM (Tempo Real), Blindagem VARCHAR(20) & Adicionais Cruzados no GastroFood, Alerta na Impressora sem Pausar Fechamento e Servidor v8.6.4 (v8.9.3)',
    notes: [
      {
        id: 'v8-9-3-ai-internal-crm-notes-realtime',
        category: 'features',
        tag: 'NOVIDADE',
        badgeColor: 'bg-amber-500/20 text-amber-300 border-amber-500/30',
        title:
          'Diagnóstico Automático da IA Luna em Anotação CRM Interna (100% Privado para Operadores & Tempo Real)',
        description:
          'Sempre que a IA Luna enfrentar qualquer anomalia técnica no lançamento do pedido/PIX ou precisar acionar um operador humano, ela agora grava automaticamente um card âmbar estruturado em "Anotação CRM" (contact_notes) detalhando o que ocorreu, o motivo técnico, o resumo completo do pedido, se o aviso saiu na impressora térmica e a orientação exata para o atendente — tudo estritamente interno, jamais enviado ao WhatsApp do cliente e exibido ao vivo via Realtime.',
        guide: {
          moduleGroup: 'chat-composer',
          moduleLabel: 'Chat ao Vivo • Aba Anotação CRM & Diagnóstico Interno da IA',
          purpose:
            'Dar visibilidade imediata ao operador sobre qualquer dificuldade enfrentada pela IA ou motivo de acionamento humano diretamente dentro da linha do tempo interna da conversa, com zero risco de vazar mensagens técnicas no WhatsApp do cliente.',
          whereToAccess: [
            '1. Menu Lateral Esquerdo ➔ Conversas (/chat)',
            '2. Abra a conversa do cliente em atendimento',
            '3. Veja na linha do tempo os cards âmbar "🤖 Luna IA (Diagnóstico CRM)" ou clique na aba "✏️ Anotação CRM" acima da caixa de digitação para registrar observações internas da equipe'
          ],
          howToTest: [
            '1. Abra qualquer conversa ativa em /chat.',
            '2. Clique na aba "✏️ Anotação CRM" logo acima do campo de mensagem para alternar para o modo interno âmbar (ou confira os cards automáticos gerados pela IA quando houver transferência/alerta).',
            '3. Confirme que a anotação aparece destacada internamente no chat e nunca é disparada para o WhatsApp do cliente.'
          ],
          uiSnapshot: {
            screenTitle: 'Tela: Chat ao Vivo (/chat) ➔ Seletor de Modo da Barra Inferior',
            contextElements: ['💬 WhatsApp', '📅 Agendar', '🤖 Card Interno Âmbar no Chat'],
            targetButtonLabel: '✏️ Anotação CRM 👆 Clique Aqui',
            targetButtonPosition:
              'Barra inferior da conversa aberta, exatamente acima do campo de digitação (ao lado da aba WhatsApp)',
            visualPreviewVariant: 'hub-labels-crm'
          },
          quickAction: {
            label: 'Ir para o Chat ao Vivo (Ver Anotação CRM)',
            route: '/chat',
            chatAction: 'highlight-composer'
          }
        }
      },
      {
        id: 'v8-9-3-order-checkout-continuity-thermal-printer-alert',
        category: 'improvements',
        tag: 'MELHORIA',
        badgeColor: 'bg-sky-500/20 text-sky-300 border-sky-500/30',
        title:
          'Fechamento Contínuo de Pedidos sem Pausa Indevida da IA + Alerta Automático na Impressora do Caixa',
        description:
          'A IA não interrompe nem pausa mais a conversa por conta própria ao finalizar pedidos confirmados pelo cliente. Caso o ERP ou gateway PIX apresente oscilação irrecuperável após a retentativa sanitizada, o sistema imprime imediatamente um aviso físico na impressora térmica do caixa (CAIXA) e documenta tudo na Anotação CRM interna mantendo o atendimento fluido.',
      },
      {
        id: 'v8-9-3-gastrofood-varchar20-cross-step-addons-fix',
        category: 'fixes',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-rose-500/20 text-rose-300 border-rose-500/30',
        title:
          'Correção de Rejeição FireDAC VARCHAR(20) e Resolução de Adicionais Extras (ex: Molho Verde em Pratos Executivos)',
        description:
          'Eliminada a falha "[FireDAC][Phys][PG][libpq] ERROR: value too long for type character varying(20)" quando um cliente adiciona subitens/molhos de outros grupos a pratos sem passo próprio de molhos (como Salmão Grelhado + Molho Verde). Todos os códigos curtos (code/codePdv <= 20 sem UUID), TipoUnitario (<= 2), Número do endereço (<= 10) e coordenadas (<= 20) agora respeitam estritamente o schema PostgreSQL do GastroFood, com auto-retry compactado de segurança.',
      }
    ]
  },
  {
    version: '8.9.2',
    date: '2026-12-18',
    summary:
      'Memória 360º do Cliente & PIX Confiável (>2 Pedidos c/ Impressora), Ficha do Contato Enriquecida, Voucher Core Bancário v3 + OAuth Google, Drilldown BI de Caixa e Servidor v8.6.3 (v8.9.2)',
    notes: [
      {
        id: 'v8-9-2-customer-profile-360-trusted-pix-printer',
        category: 'features',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
        title:
          'Memória 360º do Cliente na IA Luna, Múltiplos Endereços, Hábito de Talheres/Entrega e PIX Confiável (> 2 Pedidos) com Cupom Térmico',
        description:
          'A IA Luna agora reconhece clientes recorrentes e seus hábitos reais no GastroFood e WhatsApp: aplica automaticamente "Sem talheres descartáveis" quando o cliente não costuma pedir talher, pula a pergunta "Entrega ou Retirada?" para clientes fiéis de delivery (perguntando em qual endereço entregar quando há 2+ endereços salvos) e, ao receber comprovante PIX válido de Super Clientes (> 2 pedidos), libera o pedido direto para a cozinha e imprime aviso de conferência do PIX na impressora do caixa sem pausar a IA. A Ficha do Contato ganhou prontuário 360º, apelidos de endereço (Casa/Trabalho), preferências editáveis e linha do tempo de pedidos.',
        guide: {
          moduleGroup: 'chat-header',
          moduleLabel: 'Chat ao Vivo & Contatos • Ficha do Contato 360º & IA Luna',
          purpose:
            'Atender clientes antigos com máxima fluidez, eliminando perguntas repetitivas de talher e entrega/retirada, gerenciando múltiplos endereços (Casa/Trabalho) e destravando pedidos pagos via comprovante PIX de clientes confiáveis (> 2 pedidos) com recado impresso na impressora térmica.',
          whereToAccess: [
            '1. Menu Lateral Esquerdo ➔ Conversas (/chat) ou Contatos (/contacts)',
            '2. Abra uma conversa e clique em editar/abrir a "Ficha do Contato" do cliente',
            '3. Veja no topo o selo "⭐ Super Cliente • X pedidos", as abas de múltiplos endereços com apelido, o painel "Perfil de Compra & Preferências (Memória da IA)" e o "Histórico de Pedidos Recentes"'
          ],
          howToTest: [
            '1. Abra a Ficha do Contato de um cliente recorrente (ex: Rose Cruz) em /chat ou /contacts.',
            '2. Clique em "Sincronizar Histórico" no topo direito do modal para carregar automaticamente os pedidos do GastroFood/WhatsApp, pratos favoritos e hábitos.',
            '3. Adicione opcionalmente um 2º endereço com apelido "Trabalho" ou ajuste as preferências da IA e clique em "Salvar Alterações".'
          ],
          uiSnapshot: {
            screenTitle: 'Tela: Chat ao Vivo (/chat) ➔ Modal Ficha do Contato 360º',
            contextElements: [
              '⭐ Super Cliente • PIX Confiável',
              'Endereços: Casa / Trabalho',
              'Memória da IA & Histórico'
            ],
            targetButtonLabel: 'Sincronizar Histórico 👆 Clique Aqui',
            targetButtonPosition:
              'Canto superior direito do modal Ficha do Contato (ao lado do botão fechar)',
            visualPreviewVariant: 'hub-labels-crm'
          },
          quickAction: {
            label: 'Abrir Contatos & Fichas 360º',
            route: '/contacts'
          }
        }
      },
      {
        id: 'v8-9-2-voucher-v3-bank-ledger-google-oauth-api',
        category: 'features',
        tag: 'NOVIDADE',
        badgeColor: 'bg-amber-500/20 text-amber-300 border-amber-500/30',
        title:
          'Voucher Gestão v3: Core Bancário Imutável (SHA-256), 1º Acesso com Google OAuth em 1 Clique, Moeda Parcial e API Externa GastroFood/Totem',
        description:
          'Blindagem nível bancário no módulo de Vouchers Corporativos: ledger append-only com cadeia de hash SHA-256, vínculo obrigatório de Conta Google em 1 clique após o primeiro acesso da empresa parceira, consumo parcial de saldo como moeda virtual com QR Code dinâmico reutilizável até zerar e API REST externa autenticada (vch_live_) com validação, baixa idempotente e estorno para GastroFood e Totem.',
        guide: {
          moduleGroup: 'baileys-hub-business',
          moduleLabel: 'Vouchers & Campanhas • Core Bancário B2B & API Externa',
          purpose:
            'Garantir segurança financeira absoluta em créditos corporativos, autenticação Google obrigatória no Portal B2B e integração em tempo real de consumo parcial/integral no PDV GastroFood e Totem.',
          whereToAccess: [
            '1. Menu Lateral Esquerdo ➔ Vouchers & Campanhas (/vouchers)',
            '2. Aba "Empresas Parceiras" (todos os botões: Recarregar, Colaboradores, Emitir Lote, Acesso & Senha c/ Google OAuth, Editar Plano)',
            '3. Topo direito de /vouchers ➔ Botão "API GastroFood / Totem" para gerar chaves vch_live_ e testar endpoints'
          ],
          howToTest: [
            '1. Acesse /vouchers e clique em "API GastroFood / Totem" no cabeçalho para gerar/visualizar sua chave de integração.',
            '2. Na aba "Empresas Parceiras", clique em "Acesso & Senha" para conferir o status do vínculo Google OAuth 1-Clique ou redefinir 1º acesso.',
            '3. Emita um voucher com consumo parcial habilitado e faça uma baixa parcial no Terminal Caixa (/vouchers/scanner).'
          ],
          uiSnapshot: {
            screenTitle: 'Tela: Voucher Gestão (/vouchers) ➔ Cabeçalho & Empresas Parceiras',
            contextElements: [
              'Terminal Caixa',
              'Portal B2B (Google OAuth)',
              'Empresas Parceiras'
            ],
            targetButtonLabel: 'API GastroFood / Totem 👆 Clique Aqui',
            targetButtonPosition:
              'Barra superior direita da tela Voucher Gestão (/vouchers)',
            visualPreviewVariant: 'hub-business-profile'
          },
          quickAction: {
            label: 'Abrir Voucher Gestão',
            route: '/vouchers'
          }
        }
      },
      {
        id: 'v8-9-2-cash-reconciliation-drilldown-jantar-madrugada',
        category: 'improvements',
        tag: 'MELHORIA',
        badgeColor: 'bg-cyan-500/20 text-cyan-300 border-cyan-500/30',
        title:
          'BI & Conferência de Caixa: Drilldown Clicável em Todos os Cards Executivos e Unificação Jantar (até 23:59) / Madrugada (00:00–07:00)',
        description:
          'Todos os 11 cards de Saúde Executiva, Setores (Mesa, Delivery, Balcão) e Períodos na Conferência de Caixa agora abrem modal detalhado de auditoria ao clicar, e todas as vendas até 23:59:59 foram unificadas ao período Jantar, classificando 00:00 às 07:00 como Madrugada.',
        guide: {
          moduleGroup: 'system',
          moduleLabel: 'BI & Conferência de Caixa • Auditoria Interativa por Card & Turno',
          purpose:
            'Permitir inspecionar imediatamente quais cupons, vendas, taxas ou alertas compõem cada indicador executivo e refletir fielmente a operação noturna de restaurantes até 23:59 no Jantar.',
          whereToAccess: [
            '1. Menu Lateral Esquerdo ➔ BI & Conferência Caixa (/conferencia-caixa)',
            '2. Abra uma sessão de caixa e clique em qualquer card de Saúde Fiscal, Caixa Líquido Real, Cardápio ABC, Equipe 360º, Setores ou Períodos (Café, Almoço, Jantar, Madrugada)'
          ],
          howToTest: [
            '1. Acesse /conferencia-caixa e selecione um fechamento de caixa.',
            '2. Clique sobre qualquer um dos cards superiores ou pílulas de período (Jantar 17h–23:59 / Madrugada 00h–07h) e valide a listagem detalhada aberta no modal.'
          ],
          uiSnapshot: {
            screenTitle: 'Tela: BI & Conferência de Caixa (/conferencia-caixa)',
            contextElements: [
              'Saúde Fiscal / Caixa Líquido',
              'Jantar (17h–23:59)',
              'Madrugada (00h–07h)'
            ],
            targetButtonLabel: 'Cards Executivos & Períodos 👆 Clique Aqui',
            targetButtonPosition:
              'Painel superior de KPIs e barra de Setores & Períodos do Dia em /conferencia-caixa',
            visualPreviewVariant: 'hub-catalog-gastrofood'
          },
          quickAction: {
            label: 'Abrir BI & Conferência de Caixa',
            route: '/conferencia-caixa'
          }
        }
      }
    ]
  },
  {
    version: '8.9.1',
    date: '2026-12-17',
    summary:
      'Estabilidade Global (React Hooks, Service Worker Instantâneo, Layout 1280px, Guarda de Rascunho e Servidor v8.6.2) (v8.9.1)',
    notes: [
      {
        id: 'v8-9-1-pwa-instant-update-hooks-stability',
        category: 'fixes',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-rose-500/20 text-rose-300 border-rose-500/30',
        title:
          'Ativação Imediata de Atualizações (PWA) & Blindagem de Ordem de React Hooks',
        description:
          'Adiciona ativação imediata (skipWaiting) ao Service Worker para impedir que navegadores fiquem presos em versões antigas em cache, remove fallbacks estáticos do modal de novidades e corrige violações de rules-of-hooks em AdminDashboard e EvolutionModal.',
        guide: {
          moduleGroup: 'system',
          moduleLabel: 'Sistema & PWA • Atualização Instantânea sem Cache Preso',
          purpose:
            'Garantir que todos os operadores recebam correções e novas telas imediatamente ao recarregar o ChatBoot, eliminando erros de renderização por cache desatualizado ou troca condicional de Hooks.',
          whereToAccess: [
            '1. Menu Lateral Esquerdo ➔ Configurações / Logs de Operação (/settings/logs) ou qualquer troca de empresa',
            '2. Ao detectar nova versão no topo/rodapé, clique em Atualizar Agora ou recarregue a aba'
          ],
          howToTest: [
            '1. Abra /settings/logs e verifique que a versão exibida na interface e /version.json corresponde à 8.9.1.',
            '2. Abra e feche as configurações avançadas da instância WhatsApp (EvolutionModal) confirmando ausência de erros no console.'
          ],
          uiSnapshot: {
            screenTitle: 'Tela: Logs de Operação & Configurações (/settings/logs)',
            contextElements: [
              'Versão v8.9.1',
              'Service Worker Ativo (skipWaiting)',
              'Sem erros de React Hooks'
            ],
            targetButtonLabel: 'Atualizar / Verificar Versão 👆 Clique Aqui',
            targetButtonPosition:
              'Banner ou rodapé do menu lateral exibindo a versão ativa da build',
            visualPreviewVariant: 'hub-account-limits'
          },
          quickAction: {
            label: 'Abrir Logs de Operação',
            route: '/settings/logs'
          }
        }
      },
      {
        id: 'v8-9-1-responsive-chat-logs-cash-navigation',
        category: 'improvements',
        tag: 'MELHORIA',
        badgeColor: 'bg-cyan-500/20 text-cyan-300 border-cyan-500/30',
        title:
          'Responsividade em Desktop 1280px, Autosave Seguro em Caixas Fechados e Links Diretos no Menu',
        description:
          'Impede o corte da coluna Data/Hora em Logs de Operação e do botão Mais Opções no cabeçalho do Chat em telas 1280x800, melhora quebra de títulos nos KPIs da Conferência de Caixa, evita disparo espúrio de rascunho em sessões já fechadas e conecta os atalhos do menu lateral para BI & Conferência de Caixa (/conferencia-caixa), Vouchers & Campanhas (/vouchers) e aviso seguro em Chat Interno.',
        guide: {
          moduleGroup: 'system',
          moduleLabel: 'Interface & Navegação • Chat, Logs, Vouchers e Conferência de Caixa',
          purpose:
            'Assegurar usabilidade limpa em notebooks 1280x800, integridade dos caixas já fechados sem regravação acidental e navegação útil em 100% dos itens do menu lateral.',
          whereToAccess: [
            '1. Menu Lateral Esquerdo ➔ BI & Conferência Caixa (/conferencia-caixa)',
            '2. Menu Lateral Esquerdo ➔ Vouchers & Campanhas (/vouchers)',
            '3. Conversas (/chat) ➔ Cabeçalho superior direito da conversa (Mais Opções)'
          ],
          howToTest: [
            '1. Redimensione a janela para 1280x800 e acesse /chat e /settings/logs confirmando que nenhum botão ou coluna fica cortado.',
            '2. Abra um caixa já fechado em /conferencia-caixa e confirme que ele não dispara salvamento automático de rascunho.',
            '3. Clique nos itens BI & Conferência Caixa, Vouchers & Campanhas e Chat Interno no menu lateral.'
          ],
          uiSnapshot: {
            screenTitle: 'Tela: Menu Lateral & Conferência de Caixa (/conferencia-caixa)',
            contextElements: [
              'BI & Conferência Caixa',
              'Vouchers & Campanhas',
              'Chat Interno (Em breve)'
            ],
            targetButtonLabel: 'BI & Conferência Caixa 👆 Clique Aqui',
            targetButtonPosition:
              'Menu lateral esquerdo principal e barra superior do Chat em 1280x800',
            visualPreviewVariant: 'hub-catalog-gastrofood'
          },
          quickAction: {
            label: 'Abrir Conferência de Caixa',
            route: '/conferencia-caixa'
          }
        }
      },
      {
        id: 'v8-9-1-server-baileys-shield-8-6-2',
        category: 'fixes',
        tag: 'BACKEND v8.6.2',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
        title:
          'Motor WhatsApp v8.6.2: Blindagem assertSessions (bad-request), Pré-Validação HTTP 422 e Correções em AutoRAG/Vouchers',
        description:
          'Atualização conjunta com o backend v8.6.2: isola falhas bad-request por JID no assertSessions e evita injeção de dispositivo :0 fantasma no baileys-core, bloqueia números inválidos/placeholder no API Gateway antes da fila/socket com HTTP 422, corrige ReferenceErrors no AutoRagTrainer e agent.js, ajusta resolução de sessão no VoucherEngine e ignora UUID nulo no agendador semanal de RAG.',
        guide: {
          moduleGroup: 'chat-header',
          moduleLabel: 'Motor Baileys v8.6.2 & API Gateway • Estabilidade de Envios',
          purpose:
            'Evitar rollback de transações Signal (bad-request) causado por chamadas externas com números inválidos ou não registrados no WhatsApp e manter os workers de RAG e Vouchers livres de erros de execução.',
          whereToAccess: [
            '1. Menu Lateral Esquerdo ➔ Logs de Operação (/settings/logs)',
            '2. Conversas (/chat) ➔ Envios e recepção em tempo real'
          ],
          howToTest: [
            '1. Acesse /settings/logs e verifique que os erros transacionais assertSessions bad-request e avisos horários NIL UUID deixaram de ocorrer.',
            '2. Envie uma mensagem de teste no /chat e confirme entrega normal e atualização imediata de status.'
          ],
          uiSnapshot: {
            screenTitle: 'Tela: Logs de Operação (/settings/logs) • Saúde do Servidor',
            contextElements: [
              'Baileys v8.6.2 Estável',
              'Pré-validação HTTP 422',
              'Zero alertas NIL UUID'
            ],
            targetButtonLabel: 'Ver Logs em Tempo Real 👆 Clique Aqui',
            targetButtonPosition:
              'Tela de Logs de Operação do sistema',
            visualPreviewVariant: 'chat-header-pin'
          },
          quickAction: {
            label: 'Verificar Saúde nos Logs',
            route: '/settings/logs'
          }
        }
      }
    ]
  },
  {
    version: '8.9.0',
    date: '2026-12-17',
    summary:
      'Conferencia de Caixa: Icones de Bancos no Topo, Recusa Imediata de Duplicados e Menus Internos Recolhidos (v8.9.0)',
    notes: [
      {
        id: 'v8-9-0-bank-icons-and-priority-ordering',
        category: 'improvements',
        tag: 'MELHORIA',
        badgeColor: 'bg-cyan-500/20 text-cyan-300 border-cyan-500/30',
        title:
          'Ícones Oficiais dos Bancos e Relatórios Bancários/Maquininhas Exibidos Primeiro',
        description:
          'Reorganiza os cards de arquivos e a barra rápida do Visualizador de Relatórios para exibir sempre os Relatórios Bancários & Maquininhas (C6 Bank, Itaú, C6 Pay, Rede com seus ícones oficiais e número final da conta) no topo, seguidos pelos relatórios do Sistema PDV.',
        guide: {
          moduleGroup: 'system',
          moduleLabel: 'Conferência de Caixa • Organização de Arquivos (Banco Primeiro)',
          purpose:
            'Facilitar a identificação visual imediata de quais relatórios pertencem ao Banco/Maquininha e quais pertencem ao sistema PDV, posicionando os arquivos bancários sempre em primeiro lugar.',
          whereToAccess: [
            '1. Menu Lateral Esquerdo ➔ Conferência de Caixa (/conferencia-caixa)',
            '2. Na barra de arquivos carregados, clique no botão "Gerenciar Arquivos & Checklist"',
            '3. Veja primeiro o grupo "Relatórios Bancários & Maquininhas" com os selos oficiais (C6 Bank, C6 Pay, Rede, Itaú) e logo abaixo "Relatórios do Sistema PDV"'
          ],
          howToTest: [
            '1. Abra um fechamento na Conferência de Caixa (/conferencia-caixa) e clique em "Gerenciar Arquivos & Checklist".',
            '2. Confirme que C6 Bank OFX, C6 Pay e Rede aparecem antes dos 7 relatórios DataDivas do PDV.',
            '3. Clique em "Ver Relatório" em qualquer card e confirme a mesma ordem com ícones bancários na barra superior do visualizador.'
          ],
          uiSnapshot: {
            screenTitle: 'Tela: Conferência de Caixa (/conferencia-caixa) ➔ Arquivos Carregados',
            contextElements: [
              '🏦 Relatórios Bancários & Maquininhas',
              'C6 Bank OFX • C6 Pay • Rede',
              '🖥️ Relatórios do Sistema PDV'
            ],
            targetButtonLabel: 'Gerenciar Arquivos & Checklist 👆 Clique Aqui',
            targetButtonPosition:
              'Lado direito da barra de importação de arquivos no topo da Conferência de Caixa',
            visualPreviewVariant: 'hub-catalog-gastrofood'
          },
          quickAction: {
            label: 'Abrir Conferência de Caixa',
            route: '/conferencia-caixa'
          }
        }
      },
      {
        id: 'v8-9-0-reject-duplicate-reports-on-upload',
        category: 'features',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
        title:
          'Recusa Automática de Relatórios Duplicados na Importação',
        description:
          'Bloqueia imediatamente na entrada qualquer tentativa de importar um relatório repetido (mesmo arquivo com sufixo (1), reenvio após compactação na nuvem, subconjunto 100% contido em outro OFX/maquininha do mesmo banco ou arquivo PDV idêntico), evitando múltiplos cards duplicados na tela e preservando somente o exemplar único.',
        guide: {
          moduleGroup: 'system',
          moduleLabel: 'Conferência de Caixa • Proteção Anti-Duplicidade no Upload',
          purpose:
            'Impedir que arquivos repetidos se acumulem na tela do fechamento ou gerem ruído na conferência quando o mesmo relatório é arrastado novamente.',
          whereToAccess: [
            '1. Menu Lateral Esquerdo ➔ Conferência de Caixa (/conferencia-caixa)',
            '2. Botão "+ Adicionar Arquivos" na barra superior de arquivos'
          ],
          howToTest: [
            '1. Em um caixa já carregado, clique em "+ Adicionar Arquivos" e selecione novamente um arquivo que já esteja na lista (ex.: Relatorio-Vendas-C6Pay_Detalhado.xlsx ou Extrato OFX já coberto).',
            '2. Confirme que o sistema recusa o arquivo na hora, exibe o aviso "Relatório duplicado recusado" e não cria um segundo card.'
          ],
          uiSnapshot: {
            screenTitle: 'Tela: Conferência de Caixa (/conferencia-caixa) ➔ Barra de Arquivos',
            contextElements: [
              '10 arquivo(s) no fechamento',
              'Checklist 10/10',
              'Buscar PDV (CNPJ)'
            ],
            targetButtonLabel: '+ Adicionar Arquivos 👆 Clique Aqui',
            targetButtonPosition:
              'Barra de upload de arquivos logo acima do resumo da conferência',
            visualPreviewVariant: 'chat-history-sync'
          },
          quickAction: {
            label: 'Testar Upload na Conferência',
            route: '/conferencia-caixa'
          }
        }
      },
      {
        id: 'v8-9-0-collapsed-internal-menus-and-discreet-alerts',
        category: 'improvements',
        tag: 'MELHORIA',
        badgeColor: 'bg-amber-500/20 text-amber-300 border-amber-500/30',
        title:
          'Menus Internos Sempre Fechados ao Abrir o Caixa com Avisos Discretos Clicáveis',
        description:
          'Ao entrar ou trocar de fechamento, a gaveta de Arquivos & Checklist e o painel de Observações de Auditoria agora iniciam sempre recolhidos (fechados), substituindo blocos vermelhos piscantes por pílulas discretas e clicáveis para você abrir detalhes apenas quando desejar.',
        guide: {
          moduleGroup: 'system',
          moduleLabel: 'Conferência de Caixa • Abertura Limpa & Avisos Discretos',
          purpose:
            'Entregar uma abertura de tela limpa e focada nos números do caixa, sem abrir automaticamente gavetas de arquivos ou caixas extensas de alertas a menos que o usuário clique para inspecionar.',
          whereToAccess: [
            '1. Menu Lateral Esquerdo ➔ Conferência de Caixa (/conferencia-caixa)',
            '2. Ao abrir qualquer fechamento salvo, observe os menus de Arquivos e Auditoria já recolhidos com avisos discretos clicáveis'
          ],
          howToTest: [
            '1. Abra um fechamento na Conferência de Caixa que possua alguma observação de auditoria ou arquivo de outra data.',
            '2. Confirme que a lista de arquivos e os detalhes de auditoria permanecem fechados na abertura, mostrando apenas avisos discretos ("ver" / "Ver Detalhes") que abrem ao clicar.'
          ],
          uiSnapshot: {
            screenTitle: 'Tela: Conferência de Caixa (/conferencia-caixa) ➔ Barra Recolhida',
            contextElements: [
              '🏦 Bancos • 🖥️ PDV',
              'X observação(ões) de auditoria',
              'Gerenciar Arquivos & Checklist'
            ],
            targetButtonLabel: 'Ver Detalhes 👆 Clique Aqui',
            targetButtonPosition:
              'Faixa discreta logo abaixo da barra de upload e botão Gerenciar Arquivos',
            visualPreviewVariant: 'hub-business-profile'
          },
          quickAction: {
            label: 'Abrir Conferência Limpa',
            route: '/conferencia-caixa'
          }
        }
      }
    ]
  },
  {
    version: '8.8.9',
    date: '2026-12-17',
    summary:
      'Conferencia de Caixa: Rastreio Linha a Linha (Ver no Relatorio), Apelidos de Maquininhas (PDC para POS) e Blindagem C6 Pay D-1 pos-21h (v8.8.9)',
    notes: [
      {
        id: 'v8-8-9-raw-report-provenance-spotlight',
        category: 'features',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
        title:
          'Rastreabilidade Completa ("Ver no Relatório") com Destaque Exato da Linha de Origem',
        description:
          'Cada lançamento (Sobras, Faltas, Sugestões, Conciliados, Resumo de Urgência, Modal de Detalhes e Mesa Lado a Lado) mostra o arquivo exato, número da linha (#47), NSU/FITID, composição bruto/taxa/líquido e alertas de período original ou virada UTC pós-21h. O botão "📄 Relatório" abre o Visualizador de Relatórios Reais já posicionado e destacando a linha exata.',
        guide: {
          moduleGroup: 'system',
          moduleLabel: 'Conferência de Caixa • Rastreio de Origem no Relatório Real',
          purpose:
            'Permitir que qualquer diferença, sobra no banco ou lançamento de maquininha seja auditada em 1 clique diretamente na linha original do arquivo importado, eliminando dúvidas entre relatórios parecidos.',
          whereToAccess: [
            '1. Menu Lateral Esquerdo ➔ Conferência de Caixa (/conferencia-caixa)',
            '2. Carregue ou abra um caixa salvo e observe qualquer card em Sobras no Banco, Faltas no PDV, Sugestões ou Tabela Lado a Lado',
            '3. Clique no botão ciano "📄 Relatório" (ou "Ver no Relatório Real" dentro dos detalhes da operação)',
            '4. O visualizador abrirá automaticamente no arquivo e linha certos com destaque âmbar "👈 LINHA DE ORIGEM" e opção "Isolar só esta linha"'
          ],
          howToTest: [
            '1. Abra um fechamento na Conferência de Caixa (/conferencia-caixa) que contenha lançamentos de C6 Pay, Rede ou OFX.',
            '2. Clique em "📄 Relatório" em qualquer lançamento da lista de Sobras no Banco, Faltam no PDV ou Conciliados.',
            '3. Confirme que o visualizador abre diretamente o arquivo exato, rola até a linha marcada com "👈 LINHA DE ORIGEM" e permite clicar em "Isolar só esta linha".'
          ],
          uiSnapshot: {
            screenTitle: 'Tela: Conferência de Caixa (/conferencia-caixa) ➔ Sobras / Tabela Lado a Lado',
            contextElements: [
              'PDC / Maquininha',
              'Linha #47 • NSU',
              'Ignorar / Vincular'
            ],
            targetButtonLabel: '📄 Relatório 👆 Clique Aqui',
            targetButtonPosition:
              'Coluna de Ações nos itens de Sobras no Banco, Faltas no PDV, Resumo de Urgência e Modal de Detalhes',
            visualPreviewVariant: 'hub-catalog-gastrofood'
          },
          quickAction: {
            label: 'Abrir Conferência de Caixa',
            route: '/conferencia-caixa'
          }
        }
      },
      {
        id: 'v8-8-9-persistent-pdc-pos-nicknames',
        category: 'features',
        tag: 'NOVIDADE',
        badgeColor: 'bg-cyan-500/20 text-cyan-300 border-cyan-500/30',
        title:
          'Identificação Persistente de Maquininhas (PDC ➔ POS 01, POS 02, POS Totem...)',
        description:
          'Permite nomear códigos PDC da C6 Pay e terminais Rede como POS 01, POS 02 ou POS Totem em 1 clique. Os apelidos ficam salvos por empresa na nuvem (Supabase) e navegador, exibindo o formato padronizado POS 01 (PDC 6553598) em toda a conciliação e na aba Fórmula 1.',
        guide: {
          moduleGroup: 'system',
          moduleLabel: 'Conferência de Caixa • Identificação de Maquininhas POS',
          purpose:
            'Facilitar a identificação instantânea da maquininha física onde cada venda foi passada, sem precisar decorar os códigos numéricos de PDC nos relatórios da C6 Pay e Rede.',
          whereToAccess: [
            '1. Na Conferência de Caixa (/conferencia-caixa), clique em qualquer chip azul "PDC 6553598" ou no botão "🏷️ Maquininhas PDC" na barra de status',
            '2. Alternativa: Acesse a aba "Fórmula 1" no Modo Detalhado e localize o card "Maquininhas Memorizadas (PDC ➔ POS)"',
            '3. Escolha um atalho rápido ("POS 01", "POS 02", "POS Totem") ou digite o nome desejado e clique em Salvar'
          ],
          howToTest: [
            '1. Abra um fechamento na Conferência de Caixa com relatório da C6 Pay ou Rede carregado.',
            '2. Clique no botão "🏷️ Maquininhas PDC" ou direto sobre um código "PDC ..." na listagem.',
            '3. Salve um apelido (ex.: "POS 01") e verifique a atualização automática nas tabelas, sugestões e Visualizador de Relatórios.'
          ],
          uiSnapshot: {
            screenTitle: 'Tela: Conferência de Caixa (/conferencia-caixa) ➔ Barra & Aba Fórmula 1',
            contextElements: [
              'Salvar Rascunho',
              'Fechar Caixa',
              'Aba Fórmula 1'
            ],
            targetButtonLabel: '🏷️ Maquininhas PDC 👆 Clique Aqui',
            targetButtonPosition:
              'Barra de ações superior direita do Workspace, chips PDC nas tabelas e seção Maquininhas Memorizadas na Fórmula 1',
            visualPreviewVariant: 'hub-business-profile'
          },
          quickAction: {
            label: 'Abrir Conferência de Caixa (Maquininhas POS)',
            route: '/conferencia-caixa'
          }
        }
      },
      {
        id: 'v8-8-9-c6pay-utc-compaction-shield',
        category: 'fixes',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-amber-500/20 text-amber-300 border-amber-500/30',
        title:
          'Blindagem contra Vazamento C6 Pay D-1 pós-21h (Corte UTC) ao Compactar e Recarregar Caixas',
        description:
          'Corrige falha em que um arquivo C6 Pay de D-1 (ex.: 15/12) anexado por engano no caixa de D (16/12) tinha suas linhas pós-21h BRT (carimbadas como 16/12 em UTC) preservadas com periodStart sobrescrito na nuvem, gerando falsas sobras ao recarregar. Agora a compactação alinha a virada via originalPeriodStart antes de filtrar e o motor valida cruzamento por NSU+valor contra a sessão D-1.',
        guide: {
          moduleGroup: 'system',
          moduleLabel: 'Conferência de Caixa • Blindagem de Virada UTC C6 Pay',
          purpose:
            'Impedir falsos positivos de sobra no cartão causados por vendas pós-21h00 BRT do dia anterior carimbadas com a data seguinte pela maquininha C6 Pay e recuperáveis em 1 clique pelo botão Recalcular.',
          whereToAccess: [
            '1. Menu Lateral Esquerdo ➔ Conferência de Caixa (/conferencia-caixa)',
            '2. Carregue o caixa desejado em "Trocar Caixa" e clique no botão "Recalcular" na barra de ações'
          ],
          howToTest: [
            '1. Selecione um fechamento que possua relatório C6 Pay do dia anterior com vendas após 21:00.',
            '2. Clique em "🔄 Recalcular" no topo ou em "Menu & Ações".',
            '3. Confirme que as transações pós-21h do dia anterior são movidas automaticamente para Outras Datas e zeram o falso positivo de sobra.'
          ],
          uiSnapshot: {
            screenTitle: 'Tela: Conferência de Caixa (/conferencia-caixa) ➔ Barra Superior',
            contextElements: [
              'Trocar Caixa',
              'Salvar Rascunho',
              'Fechar Caixa'
            ],
            targetButtonLabel: '🔄 Recalcular 👆 Clique Aqui',
            targetButtonPosition:
              'Barra de ações / Menu & Ações no cabeçalho da Conferência de Caixa',
            visualPreviewVariant: 'chat-history-sync'
          },
          quickAction: {
            label: 'Abrir Conferência de Caixa (Recalcular)',
            route: '/conferencia-caixa'
          }
        }
      }
    ]
  },
  {
    version: '8.8.8',
    date: '2026-12-17',
    summary:
      'Motor RAG 3.0 Soberania Humana & Automação Semanal 7d (Consenso Multi-Agentes, Auto-Correção de Erros/Duplicidades e Expansão Contextual na Caixa Comercial) + Agendamento de Voz PTT & Texto + Áudio (App v8.8.8 / Server v8.6.0)',
    notes: [
      {
        id: 'v8-8-8-rag-v3-human-sovereignty-consensus-weekly-sync',
        category: 'features',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
        title:
          'Motor RAG 3.0: Soberania do Agente Humano, Consenso entre Atendentes, Auto-Correção/Desduplicação e Sincronização Semanal Automática (7d)',
        description:
          'Revoluciona o botão "Sincronizar Conversas no RAG" (Server v8.6.0): prioriza soberanamente as respostas de agentes humanos (+35 pts quando corrigem a IA) e absorve PDFs/áudios/fotos; agrupa perguntas equivalentes respondidas por diferentes atendentes para sintetizar a resposta padrão-ouro preservando variações de contexto (ex.: Apenas Gabinete vs. Kit Completo); identifica fatos antigos corrigidos (superseded_facts), remove chunks contraditórios ou duplicados por hash/cosseno vetorial dentro da caixa e agenda atualização incremental automática a cada 7 dias.',
        guide: {
          moduleGroup: 'system',
          moduleLabel: 'Base de Conhecimento IA • RAG 3.0 por Caixa & Automação Semanal',
          purpose:
            'Transformar o atendimento real dos seus consultores humanos na fonte soberana de verdade da IA de cada caixa (como a Comercial X-Point), unificando as melhores respostas da equipe, limpando informações antigas ou duplicadas do banco vetorial e mantendo a base atualizada automaticamente toda semana.',
          whereToAccess: [
            '1. Menu Lateral Esquerdo ➔ Conversas (/chat) ➔ Seção "Todas as conversas"',
            '2. Passe o mouse sobre a caixa desejada (ex.: Comercial X-Point) e clique no menu de 3 pontinhos (⋮)',
            '3. Clique na opção "🧠 Sincronizar Conversas no RAG"',
            '4. No painel aberto, escolha o escopo (Isolado desta Caixa ou Global), confira o card "Semanal Ativo (7d)" e clique em "Sincronizar Novas Conversas"'
          ],
          howToTest: [
            '1. No Chat ao Vivo (/chat), abra o menu (⋮) da caixa Comercial X-Point e clique em "Sincronizar Conversas no RAG".',
            '2. Verifique o card "Atualização Automática Semanal Ativa (a cada 7 dias)" e teste alternar o botão "Semanal Ativo (7d)" caso deseje pausar ou reativar.',
            '3. Inicie uma sincronização e acompanhe em tempo real os contadores de "Humano Soberano", "Consenso Agentes", "Erros/Duplic. Limpos" e "Vetores RAG 3.0" até 100%.'
          ],
          uiSnapshot: {
            screenTitle: 'Tela: Chat ao Vivo (/chat) ➔ Menu da Caixa (⋮) ➔ Sincronizar Conversas no RAG',
            contextElements: [
              '🤖 Ativar Robô I.A nesta Caixa',
              '▶️ Despausar Clientes desta Caixa',
              '🔕 Silenciar Notificações'
            ],
            targetButtonLabel: '🧠 Sincronizar Conversas no RAG 👆 Clique Aqui',
            targetButtonPosition:
              'Menu suspenso (⋮) ao lado do nome da caixa de WhatsApp na coluna lateral esquerda do Chat ao Vivo',
            visualPreviewVariant: 'chat-history-sync'
          },
          quickAction: {
            label: 'Abrir Chat ao Vivo (Menu das Caixas)',
            route: '/chat',
            chatAction: 'highlight-header'
          }
        }
      },
      {
        id: 'v8-8-8-scheduled-voice-ptt-and-text-plus-audio',
        category: 'features',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
        title:
          'Agendamento de Nota de Voz Gravada (PTT Nativo Ogg Opus) e Disparo Coordenado Texto + Áudio',
        description:
          'Permite gravar áudio direto pelo microfone ou anexar mídia no modal de Agendamento com remux automático WebM Opus para RFC 7845 Ogg Opus (nota de voz nativa PTT no WhatsApp), além de suportar agendamento combinado de Texto + Áudio em sequência natural.',
        guide: {
          moduleGroup: 'chat-composer',
          moduleLabel: 'Chat ao Vivo & Agenda • Agendamento de Voz PTT e Texto + Áudio',
          purpose:
            'Permitir que os operadores deixem notas de voz humanizadas (PTT nativo com ondas sonoras no WhatsApp) ou combinações de mensagem escrita + áudio agendadas para envio automático na data e hora exatas.',
          whereToAccess: [
            '1. Menu Lateral Esquerdo ➔ Conversas (/chat) e abra a conversa do cliente',
            '2. Acima do campo inferior de digitação, clique na aba "📅 Agendar"',
            '3. No modal de Agendamento, grave uma nota de voz no botão de microfone (com ou sem texto complementar) e confirme a data/horário'
          ],
          howToTest: [
            '1. Abra uma conversa de teste no Chat ao Vivo (/chat) e clique em "📅 Agendar".',
            '2. Digite um texto curto, grave um áudio de 3 segundos pelo microfone integrado, ouça a prévia e agende para 1 minuto à frente.',
            '3. Acompanhe o disparo automático entregando o texto e a nota de voz PTT nativa no WhatsApp do contato.'
          ],
          uiSnapshot: {
            screenTitle: 'Tela: Chat ao Vivo (/chat) ➔ Barra Inferior ➔ Aba Agendar',
            contextElements: [
              '💬 WhatsApp',
              '✏️ Anotação CRM',
              '🎙️ Gravar Nota de Voz PTT'
            ],
            targetButtonLabel: '📅 Agendar 👆 Clique Aqui',
            targetButtonPosition:
              'Barra seletora logo acima do campo de digitação na parte inferior da conversa aberta',
            visualPreviewVariant: 'chat-ptv-video'
          },
          quickAction: {
            label: 'Abrir Conversas para Agendar',
            route: '/chat',
            chatAction: 'highlight-composer'
          }
        }
      },
      {
        id: 'v8-8-8-commercial-rag-multiturn-and-hnsw-sql-boost',
        category: 'improvements',
        tag: 'MELHORIA',
        badgeColor: 'bg-cyan-500/20 text-cyan-300 border-cyan-300/30',
        title:
          'Expansão Contextual Multi-Turno na Caixa Comercial (topK = 7), Neutralização Segura de Preços Históricos e Turbo Vetorial SQL',
        description:
          'Enriquece perguntas curtas de continuação com o histórico recente da conversa antes da busca RAG, neutraliza cifras históricas fixas e links etapa=1 em trechos técnicos do Playbook comercial para preservar 100% do conhecimento técnico junto aos preços ao vivo da API Totem Pro, e eleva o índice HNSW (ef_search = 96) ignorando rascunhos legados não curados.'
      },
      {
        id: 'v8-8-8-schedule-modal-session-and-ptt-signature-guard',
        category: 'fixes',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-amber-500/20 text-amber-300 border-amber-500/30',
        title:
          'Blindagem de Sessão do Modal de Agendamento contra Re-Renders e Envio PTT Limpo sem Assinatura Textual',
        description:
          'Impede que atualizações em tempo real do painel limpem o texto digitado ou o áudio gravado enquanto o modal de agendamento estiver aberto e garante envio de notas de voz PTT com mimetype audio/ogg; codecs=opus sem injetar legenda de assinatura.'
      }
    ]
  },
  {
    version: '8.8.7',
    date: '2026-12-17',
    summary:
      'Expansão ERP API & Painel Gerencial (NF-e XML Anti-Duplicidade & Conversão, Catálogo Unificado PDV, Estoque Semanal/CMV c/ Detector de Outliers, Folha/GFD/DARF/Ponto PDF & Painel CMO + Menu Suspenso Limpo) (App v8.8.7 / Server v8.5.9)',
    notes: [
      {
        id: 'v8-8-7-erp-nfe-inventory-cmv-hr-cmo',
        category: 'features',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
        title:
          'Novo Módulo ERP: Compras NF-e XML, Catálogo Unificado PDV, Estoque/CMV e DP/Colaboradores & Painel CMO',
        description:
          'Central gerencial em 4 abas + novos endpoints REST 24/7 na API PDV (Server v8.5.9): ingestão automática de XML NF-e com trava anti-duplicidade pela chave de 44 dígitos (chNFe), bonificações CFOP 5910, conversão de embalagem (ex.: 1 CX = 5 KG / 12 UN) e fila de associação manual com aprendizado de regra por fornecedor; catálogo unificado sincronizado dos itens vendidos do PDV (unidades inteiras e fracionadas); leitura semanal de planilhas CMV/Compras com detector de anomalias unitárias; ingestão de PDFs contábeis (GFD FGTS, DARF INSS/IRRF, Holerites com desduplicação de 2 vias) + ponto/vales/férias alimentando o Cadastro de Colaboradores e cálculo executivo de CMO % e Prime Cost.',
        guide: {
          moduleGroup: 'system',
          moduleLabel: 'Conferência de Caixa • Compras, Estoque, DP & Painel CMO',
          purpose:
            'Unificar na mesma plataforma a conciliação financeira com o controle real de Compras (NF-e XML sem duplicidade), Estoque & CMV (com alerta de erros de preço na planilha), Folha/DP (GFD, DARF, Holerites e Vales do Caixa PDV) e indicador executivo de CMO % + Prime Cost sobre o faturamento.',
          whereToAccess: [
            '1. Menu Lateral ➔ Conferência Caixa (/conferencia-caixa)',
            '2. No canto superior direito do cabeçalho, clique no menu suspenso "⚙️ Ações" (ou "Abrir Menu / Ações")',
            '3. Clique em "Compras, Estoque & CMO" na seção Conciliação & Integrações Auto',
            '4. Alterne entre as 4 abas: Compras NF-e & Fila Manual | Estoque, Catálogo PDV & CMV | Folha, DP & Colaboradores | Painel CMO & Prime Cost'
          ],
          howToTest: [
            '1. Na aba "Estoque, Catálogo PDV & CMV", clique em "Sincronizar Produtos do PDV" para popular o catálogo com base nos itens vendidos dos caixas e envie sua planilha semanal de CMV/Compras.',
            '2. Na aba "Compras NF-e & Fila Manual", importe um XML NF-e (ex.: Ambev, Aurora ou Ultragaz), veja o bloqueio automático ao reenviar o mesmo XML e vincule um item pendente ajustando o fator de conversão para salvar a regra do fornecedor.',
            '3. Na aba "Folha, DP & Colaboradores", envie GFD FGTS, DARF ou Holerites em PDF, confira os colaboradores populados (com correlação automática de VALE FUNC. do PDV) e visualize o CMO % + Prime Cost na aba "Painel CMO & Prime Cost".'
          ],
          uiSnapshot: {
            screenTitle: 'Tela: Conferência Caixa (/conferencia-caixa) ➔ Menu Suspenso ➔ Compras, Estoque & CMO',
            contextElements: [
              'Recebimentos Banco (OFX)',
              'API PDV (Docs 24/7)',
              'C6-Rel'
            ],
            targetButtonLabel: '📦 Compras, Estoque & CMO 👆 Clique Aqui',
            targetButtonPosition:
              'Primeiro grupo do menu suspenso de Ações no topo direito da Conferência de Caixa',
            visualPreviewVariant: 'hub-catalog-gastrofood'
          },
          quickAction: {
            label: 'Abrir Conferência de Caixa (Menu ERP)',
            route: '/conferencia-caixa'
          }
        }
      },
      {
        id: 'v8-8-7-pdv-api-docs-and-clean-header-dropdown',
        category: 'improvements',
        tag: 'MELHORIA',
        badgeColor: 'bg-cyan-500/20 text-cyan-300 border-cyan-500/30',
        title:
          'Documentação API PDV/ERP Atualizada (Postman v2.1, cURL, C#, Node, Python, PHP) & Cabeçalho Limpo em Menu Suspenso',
        description:
          'Atualiza o modal API PDV e a Collection Postman com todos os novos endpoints (/nfe/ingest, /nfe/:cnpj, /products/*, /inventory/*, /accounting/*, /employees/:cnpj e /cmo/:cnpj) autenticados por CNPJ + x-api-key ou JWT, e agrupa os 11 atalhos operacionais da Conferência de Caixa em menu suspenso responsivo sem sobreposição de título.'
      }
    ]
  },
  {
    version: '8.8.6',
    date: '2026-12-16',
    summary:
      'Blindagem de Entregabilidade WhatsApp/Baileys (Pre-Flight @lid / tctoken 463, Integridade Criptográfica Signal Retry Multi-Device, Resolução 8/9 Dígitos em Mídias e Feedback Real de Falha no Chat) (App v8.8.6 / Server v8.5.8)',
    notes: [
      {
        id: 'v8-8-6-baileys-lid-tctoken-signal-retry-deliverability',
        category: 'fixes',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
        title:
          'Blindagem Completa de Entregabilidade no Chat (Contatos @lid / Erro 463, Signal Retry Binário & Mídias 8/9 Dígitos)',
        description:
          'Elimina perdas silenciosas de mensagens em 1 check cinza: renova proativamente tokens de privacidade (tctoken) e sessões @lid antes do envio, restaura 100% dos bytes binários (Uint8Array) em reenvios criptográficos Signal (getMessage + MessageRetryManager multi-device), aplica resolução automática de 8/9 dígitos e reparo de DDI duplicado (5555) também em áudios/PDFs/imagens, e serializa envios concorrentes na fila segura por instância (Server v8.5.8).',
        guide: {
          moduleGroup: 'chat-composer',
          moduleLabel: 'Chat ao Vivo • Motor de Entrega Garantida Baileys v7',
          purpose:
            'Garantir que toda mensagem de texto, áudio, imagem ou PDF enviada pelo Chat ao Vivo chegue efetivamente ao celular do destinatário (evoluindo para 2 checks de entrega), mesmo em contatos com privacidade @lid (erro 463/tctoken), trocas de aparelho multi-device (Signal Retry criptográfico) ou números cadastrados sem o 9º dígito / com DDI 5555 duplicado.',
          whereToAccess: [
            '1. Menu Lateral Esquerdo ➔ Conversas (/chat)',
            '2. Selecione qualquer conversa ativa na lista lateral (vinculada à caixa correspondente)',
            '3. Na Barra Inferior de Digitação, escreva a mensagem ou anexe mídia/PDF/áudio e clique em "➤ Enviar Mensagem / Anexo"'
          ],
          howToTest: [
            '1. Abra o Chat ao Vivo (/chat) e envie mensagens de texto e mídia (áudio, imagem ou PDF) para um contato real (inclusive conversas identificadas por @lid ou com variação de 8/9 dígitos).',
            '2. Observe o status evoluir de relógio (enviando) para 1 check (aceito pelo servidor) e 2 checks (entregue no aparelho destinatário) sem travar em falso positivo.',
            '3. Teste o envio para um número fixo/inexistente sem WhatsApp e verifique que o sistema bloqueia e exibe o alerta vermelho imediato com opção de reenvio.'
          ],
          uiSnapshot: {
            screenTitle: 'Tela: Chat ao Vivo (/chat) ➔ Barra Inferior de Envio & Status de Entrega Real',
            contextElements: [
              '🔒 Caixa Vinculada da Conversa',
              '📎 Anexar Mídia / PDF / Áudio',
              '✓✓ Confirmação Real de Entrega'
            ],
            targetButtonLabel: '➤ Enviar Mensagem / Anexo 👆 Clique Aqui',
            targetButtonPosition:
              'Barra inferior direita da conversa aberta no Chat ao Vivo (/chat), ao lado do campo de digitação e anexos',
            visualPreviewVariant: 'chat-header-pin'
          },
          quickAction: {
            label: 'Abrir Chat ao Vivo',
            route: '/chat'
          }
        }
      },
      {
        id: 'v8-8-6-honest-nack-error-feedback-and-strict-inbox',
        category: 'improvements',
        tag: 'MELHORIA',
        badgeColor: 'bg-cyan-500/20 text-cyan-300 border-cyan-500/30',
        title:
          'Alerta Imediato de Número Sem WhatsApp / Recusa da Meta (NACK) & Trava Estrita da Caixa da Conversa',
        description:
          'Números fixos/inexistentes sem conta WhatsApp ativa ou mensagens recusadas assincronamente pela Meta (NACK 463/479) agora exibem imediatamente alerta vermelho com o motivo exato na bolha e na lista lateral (liberando o botão de reenvio sem bloqueio de deduplicação), além de garantir que o envio saia sempre pela caixa vinculada à conversa selecionada.'
      }
    ]
  },
  {
    version: '8.8.5',
    date: '2026-12-15',
    summary:
      'Guia Passo a Passo Campo a Campo & Blindagem Anti-Autofill na Central C6-Rel + Eliminação do Falso Loop de Logs Externos no DevLogger (App v8.8.5 / Server v8.5.7)',
    notes: [
      {
        id: 'v8-8-5-c6-rel-field-guides-and-anti-autofill',
        category: 'improvements',
        tag: 'MELHORIA',
        badgeColor: 'bg-cyan-500/20 text-cyan-300 border-cyan-500/30',
        title: 'Guia Passo a Passo Campo a Campo & Blindagem Anti-Autofill na Central C6-Rel (C6 Bank mTLS & PayGo)',
        description:
          'Roteiro visual em 3 etapas no topo da aba de homologação e orientação didática ("Onde encontrar no C6 Bank" + "Como preencher" + formato esperado) em 100% dos campos do modal C6-Rel. Inclui detector preventivo de troca entre arquivos .crt/.key ou certificado A1 (.pfx) de Nota Fiscal e bloqueio definitivo contra preenchimento automático de e-mail/senha pelo navegador.',
        guide: {
          moduleGroup: 'system',
          moduleLabel: 'Conferência de Caixa • Central C6-Rel (Guia de Homologação mTLS)',
          purpose:
            'Guiar qualquer gestor ou financeiro passo a passo na configuração das credenciais mTLS e OAuth2 do C6 Bank (onde gerar no portal PJ/Developers, como preencher cada campo e qual arquivo subir), impedindo erros de certificado trocado (.crt × .key ou A1 .pfx) e bloqueando o autofill indevido de senhas salvas do navegador.',
          whereToAccess: [
            '1. Menu Lateral ➔ Conferência Caixa (/conferencia-caixa)',
            '2. Na barra superior da tela (ou na área de Upload de Arquivos), localize o botão dividido "🏛️ C6-Rel | ⚙️"',
            '3. Clique na engrenagem "⚙️" para abrir a Central de Integração C6-Rel na aba "Credenciais & Homologação mTLS"'
          ],
          howToTest: [
            '1. Acesse Conferência Caixa (/conferencia-caixa) e clique na engrenagem "⚙️" do botão "🏛️ C6-Rel | ⚙️".',
            '2. Confira o roteiro em 3 etapas no topo e os blocos "Onde encontrar no C6 Bank" + "Como preencher" em cada campo (Client ID, Client Secret, Certificado .crt, Chave .key, Pix Key, Estabelecimento C6 Pay e Webhook).',
            '3. Verifique que o navegador não injeta e-mail/senha salvos automaticamente nos campos de credenciais e teste o alerta preventivo ao colar ou anexar um conteúdo de chave/certificado invertido.'
          ],
          uiSnapshot: {
            screenTitle: 'Tela: Conferência Caixa (/conferencia-caixa) ➔ Botão C6-Rel | ⚙️ ➔ Guia Passo a Passo mTLS',
            contextElements: [
              'Checklist dos Relatórios (7+3)',
              '🎓 Treinamento',
              '🏛️ Recebimentos Banco (OFX)'
            ],
            targetButtonLabel: '🏛️ C6-Rel | ⚙️ 👆 Clique Aqui',
            targetButtonPosition:
              'Engrenagem ⚙️ no botão dividido "C6-Rel | ⚙️" no topo esquerdo da barra de ações da Conferência de Caixa',
            visualPreviewVariant: 'hub-business-profile'
          },
          quickAction: {
            label: 'Abrir Conferência de Caixa',
            route: '/conferencia-caixa'
          }
        }
      },
      {
        id: 'v8-8-5-fix-devlogger-external-polling-duplicate-loop',
        category: 'fixes',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-amber-500/20 text-amber-300 border-amber-500/30',
        title: 'Eliminação do Falso Loop [INSTANCE_NOT_FOUND] no DevLogger & Cooldown Pós-Deploy no API Gateway',
        description:
          'Deduplicação determinística por ID único dos logs do Servidor Node.js entre SSE e /recent-errors no DevLogger (preservando o horário real do evento), isolamento do buffer de erros contra polling externo de instâncias descomissionadas e hidratação automática de cooldown cold-start no backend (v8.5.7).'
      }
    ]
  },
  {
    version: '8.8.4',
    date: '2026-12-15',
    summary:
      'Conciliação de Recebimentos no Banco (OFX × Vendas PDV, Lotes D+1 e Radar de Chargebacks) & Botão C6-Rel mTLS / PayGo EDI em 1 Clique (App v8.8.4 / Server v8.5.6)',
    notes: [
      {
        id: 'v8-8-4-bank-settlement-ofx-reconciliation',
        category: 'features',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
        title: 'Conciliação de Recebimentos no Banco (Liquidação OFX × Vendas PDV, Lotes D+1 & Radar de Chargebacks)',
        description:
          'Novo painel dedicado de auditoria financeira que cruza todas as vendas eletrônicas dos fechamentos de caixa (PIX D+0, Cartão Débito e Crédito D+1 útil, Rede e C6 Pay) contra os créditos reais do extrato bancário OFX. Agrupa automaticamente vendas de sexta/sábado/domingo e feriados no próximo dia útil bancário, desconta taxas MDR esperadas, identifica vendas em trânsito ou aguardando extrato OFX e ativa o Radar de Chargebacks, Estornos e Atrasos com resolução auditada.',
        guide: {
          moduleGroup: 'system',
          moduleLabel: 'Conferência de Caixa • Recebimentos Banco (OFX)',
          purpose:
            'Garantir que cada venda em PIX, Débito ou Crédito registrada no PDV realmente caiu na conta bancária da empresa (OFX), conciliando lotes D+1 útil, fins de semana, taxas de maquininha (Rede/C6 Pay) e alertando imediatamente qualquer chargeback, estorno ou repasse em atraso.',
          whereToAccess: [
            '1. Menu Lateral ➔ Conferência Caixa (/conferencia-caixa)',
            '2. Na barra superior da tela (ao lado de Agenda e Trocar Caixa), clique no botão esmeralda "🏛️ Recebimentos Banco (OFX)"',
            '3. Navegue pelas 4 abas: "Lotes por Data de Depósito", "Vendas Individuais", "Radar de Chargebacks & Atrasos" e "Extratos OFX"'
          ],
          howToTest: [
            '1. Acesse Conferência Caixa (/conferencia-caixa) e clique em "🏛️ Recebimentos Banco (OFX)" no cabeçalho superior.',
            '2. Selecione o período desejado (7d, 15d, 30d ou Mês) ou envie extratos OFX complementares dos dias seguintes (D+1/segunda-feira).',
            '3. Confira os KPIs de Total Vendido × Depositado no Banco, abra um lote D+1 para ver as vendas de fim de semana agrupadas e audite eventuais alertas na aba de Chargebacks & Atrasos.'
          ],
          uiSnapshot: {
            screenTitle: 'Tela: Conferência Caixa (/conferencia-caixa) ➔ Barra Superior ➔ Recebimentos Banco (OFX)',
            contextElements: [
              '🏛️ C6-Rel | ⚙️',
              '🎓 Treinamento',
              '🗓️ Agenda',
              '🕒 Trocar Caixa'
            ],
            targetButtonLabel: '🏛️ Recebimentos Banco (OFX) 👆 Clique Aqui',
            targetButtonPosition:
              'Barra superior direita da Conferência de Caixa, entre o botão "Agenda" e o seletor "Trocar Caixa"',
            visualPreviewVariant: 'hub-account-limits'
          },
          quickAction: {
            label: 'Abrir Conferência de Caixa',
            route: '/conferencia-caixa'
          }
        }
      },
      {
        id: 'v8-8-4-c6-rel-one-click-mtls-paygo-edi',
        category: 'features',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
        title: 'Botão C6-Rel em 1 Clique (Integração Direta mTLS C6 Bank + Padrão EDI & Chargebacks PayGo)',
        description:
          'Novo botão dividido "C6-Rel | ⚙️" para captura automática em 1 clique do Extrato C6 Bank (OFX 336), PIX recebidos/devolvidos, vendas C6 Pay e Chargebacks via túnel seguro mTLS X.509 + OAuth2 no backend (v8.5.6), além de homologação guiada em 6 etapas (Sandbox/Produção) e importador nativo de arquivos financeiros no padrão EDI PayGo/C6 Pay (registros 0, 1/CV, 2/AJ chargeback e 9).',
        guide: {
          moduleGroup: 'system',
          moduleLabel: 'Conferência de Caixa • Central C6-Rel (mTLS & EDI PayGo)',
          purpose:
            'Eliminar o download e upload manual diário de extratos e planilhas do C6 Bank, buscando diretamente via API oficial mTLS o extrato OFX, PIX, recebíveis C6 Pay (D+0 e D+1 útil) e alertas de chargeback em 1 clique — ou importando arquivos posicionais/CSV no layout EDI PayGo.',
          whereToAccess: [
            '1. Menu Lateral ➔ Conferência Caixa (/conferencia-caixa)',
            '2. Na barra superior da tela (ou dentro da grade de Upload de Arquivos e na tela Recebimentos Banco), localize o botão "🏛️ C6-Rel | ⚙️"',
            '3. Clique em "⚙️" para configurar/testar o certificado mTLS (.crt/.key + Client ID/Secret) ou importar arquivo EDI PayGo, e clique direto em "🏛️ C6-Rel" para capturar os relatórios em 1 clique'
          ],
          howToTest: [
            '1. Em Conferência Caixa (/conferencia-caixa), clique na engrenagem "⚙️" ao lado do botão "C6-Rel".',
            '2. Na aba "Credenciais & Homologação mTLS", informe o certificado X.509 (.crt/.key) e Client ID/Secret e clique em "Testar Conexão & Homologar 6 Etapas" (ou abra a aba "Arquivo EDI PayGo" para importar um lote EDI).',
            '3. Com o ponto verde ativo no botão, clique diretamente em "🏛️ C6-Rel" para injetar automaticamente o Extrato OFX 336, vendas C6 Pay e eventuais chargebacks na conferência!'
          ],
          uiSnapshot: {
            screenTitle: 'Tela: Conferência Caixa (/conferencia-caixa) ➔ Cabeçalho Superior & Área de Arquivos',
            contextElements: [
              'Checklist dos Relatórios (7+3)',
              '🎓 Treinamento',
              '🏛️ Recebimentos Banco (OFX)'
            ],
            targetButtonLabel: '🏛️ C6-Rel | ⚙️ 👆 Clique Aqui',
            targetButtonPosition:
              'Primeiro botão de ação à esquerda na barra superior da Conferência de Caixa (e no topo da área de Upload)',
            visualPreviewVariant: 'hub-business-profile'
          },
          quickAction: {
            label: 'Abrir Conferência de Caixa',
            route: '/conferencia-caixa'
          }
        }
      }
    ]
  },
  {
    version: '8.8.3',
    date: '2026-12-14',
    summary:
      'Visualizador Individual de Relatórios Reais Clicáveis na Conferência de Caixa com Organização para Análise, Filtros, Busca e Visão Integral das Fitas TXT (App v8.8.3)',
    notes: [
      {
        id: 'v8-8-3-clickable-raw-reports-viewer',
        category: 'features',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
        title: 'Visualizador Individual de Relatórios Reais Clicáveis (100% Fiéis ao Arquivo Enviado)',
        description:
          'Todos os cards de relatórios na grade de arquivos e no Checklist (7+3) agora são clicáveis e abrem a tela dedicada do Relatório Real Original. Organiza os dados 100% reais de cada arquivo individual (sem mutar valores nem misturar ajustes) com busca instantânea, ordenação, filtros por módulo/forma/status/data, somatórios reais e navegação em 1 clique entre os 10 relatórios.',
        guide: {
          moduleGroup: 'system',
          moduleLabel: 'Conferência de Caixa • Arquivos & Checklist',
          purpose:
            'Permitir inspecionar e auditar individualmente qualquer um dos relatórios enviados (planilhas PDV, maquininhas Rede/C6 Pay, extrato OFX, planilha de conferência e fitas TXT) com seus valores e registros 100% originais, porém organizados com filtros, busca e somatórios para análise rápida.',
          whereToAccess: [
            '1. Menu Lateral ➔ Conferência Caixa (/conferencia-caixa)',
            '2. Na barra de arquivos no topo, expanda [Gerenciar Arquivos & Checklist]',
            '3. Clique em qualquer card de relatório (selo [👁 Ver Relatório]) ou em qualquer item enviado dentro de [Ver Checklist (7+3)]'
          ],
          howToTest: [
            '1. Expanda a grade de arquivos de uma conferência e clique em qualquer um dos cards (ex.: vendas_do_dia.xlsx, Extrato OFX ou fechamento_cego.txt).',
            '2. Use a busca, a ordenação e as pílulas de filtro (por data, módulo, forma de pagamento ou status) e veja os somatórios reais da seleção atualizarem no topo.',
            '3. Utilize as pílulas superiores ou as setas [← / →] para navegar entre todos os relatórios enviados sem fechar a tela (e alterne para "Fita Original (.txt)" nos relatórios em texto).'
          ],
          uiSnapshot: {
            screenTitle: 'Tela: Conferência Caixa (/conferencia-caixa) ➔ Grade de Arquivos & Checklist dos Relatórios',
            contextElements: [
              'Checklist dos Relatórios (10/10 • 100%)',
              'Cards de Relatórios Enviados (.txt, .xlsx, .ofx)',
              'Navegação Rápida entre Relatórios (1/10)'
            ],
            targetButtonLabel: '👁 Ver Relatório (Clique em qualquer card)',
            targetButtonPosition:
              'Grade de cards de relatórios abaixo do Checklist dos Relatórios no topo da Conferência',
            visualPreviewVariant: 'hub-catalog-gastrofood'
          },
          quickAction: {
            label: 'Abrir Conferência de Caixa',
            route: '/conferencia-caixa'
          }
        }
      },
      {
        id: 'v8-8-3-txt-sold-products-and-original-tape',
        category: 'improvements',
        tag: 'MELHORIA',
        badgeColor: 'bg-sky-500/20 text-sky-300 border-sky-500/30',
        title: 'Leitura Completa de Produtos Vendidos na Fita Mov.Caixa & Modo Fita Original (.txt)',
        description:
          'Enriquece o parser das fitas .txt para preservar a tabela de Produtos Vendidos e Complementos da fita Mov.Caixa e disponibiliza o alternador "Visão Organizada × Fita Original (.txt)" com cópia em 1 clique.'
      }
    ]
  },
  {
    version: '8.8.2',
    date: '2026-12-14',
    summary:
      'Checklist Interativo de Pendentes com Botão OK Item a Item e Limpeza Imediata da Tela, Alerta de Divergência com Fita TXT e Progresso no Espelho (App v8.8.2)',
    notes: [
      {
        id: 'v8-8-2-pending-ok-checklist-clearing',
        category: 'features',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
        title: 'Conferência Passo a Passo de Pendentes (Botão ✓ OK com Limpeza Imediata da Tela)',
        description:
          'Novo sistema de conferência na linha Pendentes: a lista abre na fila "A Conferir" e, ao clicar em [✓ OK] em cada lançamento pendente, ele limpa imediatamente da tela atualizando a barra de progresso financeira (confirmados × falta conferir). Inclui abas A Conferir / Conferidos OK / Todos, botão Desfazer último OK, atalho "OK nos c/ cliente no TXT" para isolar divergências e selo de evolução automática no Espelho (Conferindo X/Y ➔ ✓ Y/Y Conferidos OK).',
        guide: {
          moduleGroup: 'system',
          moduleLabel: 'Conferência de Caixa • Pendentes',
          purpose:
            'Permitir que o operador valide nota por nota dos Pendentes/Fiado clicando em OK para limpar a fila visualmente sem perder o controle do que falta conferir e isolando rapidamente lançamentos que não saíram na fita de Fechamento TXT.',
          whereToAccess: [
            '1. Menu Lateral ➔ Conferência Caixa (/conferencia-caixa)',
            '2. No quadro Espelho RelConferencia, clique na linha [> Pendentes]',
            '3. Na aba [Todos do PDV], utilize o painel [Checklist OK Item a Item] e o botão verde [✓ OK] ao lado de cada lançamento'
          ],
          howToTest: [
            '1. Abra um fechamento que possua lançamentos em Pendentes e clique na linha [Pendentes] do Espelho.',
            '2. Clique no botão verde [✓ OK] em qualquer nota pendente e veja o item limpar imediatamente da fila "A Conferir", atualizando a barra de progresso e o valor restante.',
            '3. Quando houver divergência com a fita TXT, teste o botão [OK nos c/ cliente no TXT] para deixar na tela apenas o lançamento sem cliente no TXT, ou alterne para [Conferidos OK] / [Desfazer último OK].'
          ],
          uiSnapshot: {
            screenTitle: 'Tela: Conferência Caixa (/conferencia-caixa) ➔ Conciliação Detalhada — Pendentes',
            contextElements: [
              'Barra Checklist OK Item a Item (A Conferir • Conferidos OK • Todos)',
              'Desfazer último OK',
              'Mover para: Dinheiro | Cartão | Pix'
            ],
            targetButtonLabel: '✓ OK',
            targetButtonPosition:
              'Botão verde em destaque à direita de cada nota pendente (antes de "Mover para:")',
            visualPreviewVariant: 'hub-labels-crm'
          },
          quickAction: {
            label: 'Abrir Conferência de Caixa',
            route: '/conferencia-caixa'
          }
        }
      },
      {
        id: 'v8-8-2-pending-txt-divergence-and-mirror-badge',
        category: 'improvements',
        tag: 'MELHORIA',
        badgeColor: 'bg-sky-500/20 text-sky-300 border-sky-500/30',
        title: 'Selo de Progresso no Espelho & Destaque de Pendente Sem Cliente na Fita TXT',
        description:
          'Destaca automaticamente com alerta âmbar os pedidos pendentes do PDV que não constam na relação de devedores do Fechamento TXT, persiste os OKs na nuvem entre computadores sem distorcer o valor REAL do caixa e evolui o selo da linha Pendentes no Espelho até "✓ Y/Y Conferidos OK".'
      }
    ]
  },
  {
    version: '8.8.1',
    date: '2026-12-13',
    summary: 'Mapa Operacional dos 3 Setores (Mesa, Delivery, Balcão) por Período (Café, Almoço, Jantar) e Auditoria Estruturada de Cancelamentos e Itens Zerados (App v8.8.1)',
    notes: [
      {
        id: 'v8-8-1-sectors-periods-explorer',
        category: 'features',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
        title: 'Mapa Interativo dos 3 Grandes Setores (Mesa, Delivery e Balcão) × Períodos (Café, Almoço e Jantar)',
        description:
          'Nova seção clicável no Mapa de Conferência de Caixa permitindo inspecionar em 1 clique o desempenho de Atendimento Mesa (Salão), Atendimento Delivery (Casa, incluindo GastroFood, DataDivas e ChatBot-CRM) e Atendimento Balcão (Retirada), cruzado com os turnos Café da Manhã (07:00–11:00), Almoço (11:00–17:00) e Jantar (17:00–23:00), revelando produtos vendidos, mix de pagamentos, equipe ativa e alertas de cada janela.',
        guide: {
          moduleGroup: 'system',
          moduleLabel: 'Conferência de Caixa',
          purpose:
            'Dar visibilidade imediata ao gestor sobre o que aconteceu e o que vendeu em cada um dos 3 grandes setores da empresa (Mesa, Delivery e Balcão) e em cada faixa de horário (Café, Almoço e Jantar).',
          whereToAccess: [
            '1. Menu Lateral ➔ Conferência Caixa (/conferencia-caixa)',
            '2. No painel superior, clique em qualquer card da faixa [Setores da Operação & Períodos do Dia] (Mesa, Delivery, Balcão ou Café/Almoço/Jantar)',
            '3. Ou acesse diretamente a aba [Setores & Pedidos PDV] para combinar filtros de Setor + Período em tempo real'
          ],
          howToTest: [
            '1. Abra Conferência Caixa (/conferencia-caixa) em um fechamento com relatórios PDV Vendas e Itens Vendidos.',
            '2. Clique em [Café da Manhã (07:00–11:00)], [Almoço (11:00–17:00)] ou [Jantar (17:00–23:00)] e depois em [Atendimento Mesa], [Atendimento Delivery] ou [Atendimento Balcão].',
            '3. Confira no painel "O que Vendeu neste Recorte" os produtos líderes, categorias, meios de pagamento, cancelamentos/itens R$ 0,00 e a lista filtrada de comandas abaixo.'
          ],
          uiSnapshot: {
            screenTitle: 'Tela: Conferência Caixa (/conferencia-caixa) ➔ Setores & Pedidos PDV',
            contextElements: [
              'Vendas por Período (Café • Almoço • Jantar)',
              '3 Cards de Setores (Mesa • Delivery • Balcão)',
              'O que Vendeu neste Recorte'
            ],
            targetButtonLabel: 'Setores & Pedidos PDV',
            targetButtonPosition:
              'Faixa clicável no topo do Mapa da Conferência e aba [Setores & Pedidos PDV] no Workbench',
            visualPreviewVariant: 'hub-business-profile'
          },
          quickAction: {
            label: 'Abrir Conferência de Caixa',
            route: '/conferencia-caixa'
          }
        }
      },
      {
        category: 'features',
        title: 'Auditoria Estruturada de Cancelamentos & Detalhamento Forense de Itens R$ 0,00',
        description:
          'Exibe horário, período, quem lançou (garçom), quem cancelou e canal de exclusão (App Garçom vs Caixa/Terminal), motivo limpo extraído, código, categoria, preço unitário e separação por ocupação da mesa; nos itens da comanda, alerta itens zerados cujo código tem preço habitual cobrado no turno (ex.: ADICIONAL GUARNICAO) e vincula baixas R$ 0,00 registradas em vendas_do_dia.',
        guide: {
          moduleGroup: 'system',
          moduleLabel: 'Conferência de Caixa',
          purpose:
            'Rastrear com precisão quem lançou e quem cancelou cada item (no App Garçom ou no Caixa) e auditar itens com valor R$ 0,00 nas comandas confrontando com o preço habitual praticado no dia.',
          whereToAccess: [
            '1. Menu Lateral ➔ Conferência Caixa (/conferencia-caixa)',
            '2. Para visão geral de cancelamentos: clique no card [Cancelados] na barra de métricas do topo',
            '3. Para auditar uma comanda específica e seus itens R$ 0,00: clique em qualquer pedido/mesa para abrir o modal de detalhamento da operação'
          ],
          howToTest: [
            '1. Abra uma comanda com evento de cancelamento ou item R$ 0,00 (ex.: ADICIONAL GUARNICAO).',
            '2. Verifique no bloco de Cancelamento os 4 quadros: Horário, Quem Lançou, Quem Cancelou (App Garçom / Caixa) e Motivo & Terminal, além da indicação caso o cancelamento pertença a outra ocupação da mesma mesa.',
            '3. Confira nos Itens da Comanda o alerta âmbar de preço habitual em itens zerados e eventuais baixas R$ 0,00 anteriores vinculadas.'
          ],
          uiSnapshot: {
            screenTitle: 'Tela: Conferência Caixa (/conferencia-caixa) ➔ Modal da Comanda & Modal Cancelados',
            contextElements: [
              'Eventos de Auditoria neste Pedido / Mesa',
              'Itens da Comanda / Pedido',
              'Alerta Item Zerado • Preço Habitual'
            ],
            targetButtonLabel: 'Ver Itens / Cancelados',
            targetButtonPosition:
              'Card [Cancelados] no topo da Conferência ou botão [Ver Itens] em qualquer pedido',
            visualPreviewVariant: 'hub-account-limits'
          },
          quickAction: {
            label: 'Abrir Conferência de Caixa',
            route: '/conferencia-caixa'
          }
        }
      },
      {
        category: 'improvements',
        title: 'Isolamento de Baixas Zeradas e Ocupações Reutilizadas da Mesma Mesa',
        description:
          'Evita que itens R$ 0,00 encerrados em baixa zerada anterior se misturem silenciosamente com os produtos pagos do próximo cliente na mesma mesa, mantendo bloco próprio de auditoria na comanda.'
      }
    ]
  },
  {
    version: '8.8.0',
    date: '2026-12-12',
    summary: 'Isolamento Multi-Tenant Estrito entre Empresas e Caixas, Correção de Leitura de PDFs no Gemini (DocumentAnalyzer), Fallback LID↔PN em Grupos Baileys e Anti-Timeout HybridRAG em Bases 111k+ Chunks (App v8.8.0 / Server v8.5.5)',
    notes: [
      {
        id: 'v8-8-0-strict-multi-tenant-isolation',
        category: 'fixes',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-rose-500/20 text-rose-300 border-rose-500/30',
        title: 'Isolamento Multi-Tenant Estrito de Conversas, Caixas e Notificações entre Empresas',
        description:
          'Impede definitivamente que conversas, contatos com mesmo telefone ou caixas WhatsApp de outra empresa do mesmo grupo econômico apareçam ou se mesclem dentro do workspace selecionado (inclusive para super-administradores), com auto-cura imediata de snapshots em cache local e escopo estrito de tenant_id em Realtime, deep-links de notificação e histórico de mensagens.'
      },
      {
        id: 'v8-8-0-document-analyzer-gemini-v1beta-fix',
        category: 'fixes',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-rose-500/20 text-rose-300 border-rose-500/30',
        title: 'Correção da Interpretação Multimodal de PDFs e Comprovantes no DocumentAnalyzer',
        description:
          'Normalização estrita do payload { contents } enviado ao SDK @google/generative-ai (eliminando falhas HTTP 400 Invalid JSON payload em PDFs como comprovantes e e-tickets), além de cache de cooldown de 12h para modelos indisponíveis no DocumentAnalyzer, ImageAnalyzer e AudioTranscriber.'
      },
      {
        id: 'v8-8-0-baileys-ts-lid-group-senderkey',
        category: 'fixes',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-rose-500/20 text-rose-300 border-rose-500/30',
        title: 'Sincronização LID↔PN de SenderKey em Grupos nos Fontes TypeScript do Baileys',
        description:
          'Portabilidade completa do fallback de SenderKey por participantAlt (LID↔PN) em mensagens skmsg de grupo, acionamento nativo de retry receipt e serialização limpa de erros Signal diretamente nos fontes TypeScript compilados pelo container Docker.'
      },
      {
        id: 'v8-8-0-hybrid-rag-hnsw-timeout-and-gateway-backoff',
        category: 'improvements',
        tag: 'MELHORIA',
        badgeColor: 'bg-sky-500/20 text-sky-300 border-sky-500/30',
        title: 'Otimização Anti-Timeout do HybridRAG (111k+ Chunks) & Backoff Progressivo no API Gateway',
        description:
          'Separação do filtro vector_threshold da busca top-K HNSW com limite max_scan_tuples=5000 e compactação de termos FTS para eliminar statement timeout no PostgreSQL, somada a backoff progressivo (1h ➔ 4h ➔ 12h ➔ 24h) para conter logs repetitivos de integrações PDV externas desconectadas ou com API Key inválida.'
      }
    ]
  },
  {
    version: '8.7.9',
    date: '2026-12-10',
    summary: 'Blindagem Definitiva Anti-Saudação Duplicada (Luna IA + FlowEngine + Idempotência Pós-Timeout), Proteção de Conversas Históricas no SnoozeManager e Otimização de Busca Global FTS (App v8.7.9 / Server v8.5.4)',
    notes: [
      {
        id: 'v8-7-9-anti-duplicate-welcome-luna-flow',
        category: 'fixes',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-rose-500/20 text-rose-300 border-rose-500/30',
        title: 'Eliminação Definitiva de Boas-Vindas Duplicadas na Luna IA e no FlowEngine',
        description:
          'Bloqueio multicamada contra repetição de "Olá, seja bem-vindo": memória de saudação de 2h entre sub-robôs (Luna Recepção -> Luna Menu) mesmo após clique rápido em Resolver, sanitizador pós-geração de cumprimentos/reapresentações redundantes, supressão quando a saudação do aparelho WhatsApp Business já respondeu o "Olá", cooldown de sessão ativa (6h) com mutex por conversa em fluxos ALL do Typebot/FlowEngine e eliminação de retry cego em TIMEOUT_BAILEYS_SOCKET_SEND.'
      },
      {
        id: 'v8-7-9-snooze-historical-protection',
        category: 'fixes',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-rose-500/20 text-rose-300 border-rose-500/30',
        title: 'Proteção de Tickets Históricos e Resolvidos na Expiração de Pausa Temporária',
        description:
          'Impede que o monitor de expiração de pausas temporárias da IA reabra conversas antigas (>12h) ou já resolvidas para a fila ativa e bloqueia injeção Realtime de conversas históricas dormentes na caixa aberta.'
      },
      {
        id: 'v8-7-9-global-search-fts-optimization',
        category: 'improvements',
        tag: 'MELHORIA',
        badgeColor: 'bg-sky-500/20 text-sky-300 border-sky-500/30',
        title: 'Busca Global Instantânea com Full-Text Search (GIN) Paralelo',
        description:
          'Substituição de varredura ILIKE longa por índice GIN Full-Text Search paralelo na busca global de mensagens, reduzindo o tempo de resposta de ~8000ms para ~135ms em contas de alto volume.'
      }
    ]
  },
  {
    version: '8.7.8',
    date: '2026-12-10',
    summary: 'Adequação Oficial API GastroFood (5 Etapas + Integração PDV DataDivas), Prevenção de Duplicidade Pós-Timeout, Retomada em Massa da IA Luna e Redirecionamento de Conexões no FlowBuilder (App v8.7.8 / Server v8.5.3)',
    notes: [
      {
        id: 'v8-7-8-gastrofood-official-5steps',
        category: 'features',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
        title: 'Firewall Oficial de 5 Etapas na API GastroFood & Integração 100% com PDV DataDivas',
        description:
          'Adequação completa da Luna IA à especificação oficial do GastroFood: validação de loja aberta (GetHorarioAtendimento no início e no fechamento), cálculo real de raio/taxa em GetTaxaEntrega com AOrigem do cliente (eliminando Distancia = 0 km mesmo em endereços salvos), checagem ao vivo de disponibilidade (ValidateGroups/ProductsByDisponibility), payload puro { jsOrder } com origin: 13 e items[i].price somado aos adicionais (TipoCalcCustom 0/1/2), além de lock atômico por (loja + telefone) e recuperação pós-timeout em BnPedido.',
        guide: {
          moduleGroup: 'baileys-hub-catalog',
          moduleLabel: 'Automações IA Luna • Integração GastroFood & PDV',
          purpose:
            'Garantir que todo pedido lançado pela IA no WhatsApp valide horário da loja, raio de entrega, distância real em km, disponibilidade de itens/turnos e integre automaticamente no PDV DataDivas sem duplicidade.',
          whereToAccess: [
            '1. Menu Lateral Esquerdo ➔ Configurações (/settings) ➔ Aba "Integrações & API GastroFood"',
            '2. Confira o ID da Loja (gfood_store_id), Link do Cardápio e endpoints oficiais v6',
            '3. No Chat ao Vivo (/chat), acompanhe os pedidos lançados automaticamente pela Luna Pedido'
          ],
          howToTest: [
            '1. Envie um pedido de teste no WhatsApp para uma loja integrada ao GastroFood (com item + adicional pago e endereço salvo ou novo CEP).',
            '2. Verifique que a Luna consulta a taxa e a distância real antes do resumo (bloqueando endereços fora do raio).',
            '3. Confirme o pedido e valide no Gestor/PDV que o pedido entrou com origin = 13, distância real em km e valor unitário somado aos adicionais.'
          ],
          uiSnapshot: {
            screenTitle: 'Tela: Configurações da Conta (/settings) ➔ Integração Oficial GastroFood v6',
            contextElements: ['🏪 ID Loja GastroFood', '🗺️ Taxa & Raio GetTaxaEntrega', '🧾 FinalizeOrder (origin: 13)'],
            targetButtonLabel: 'Salvar & Testar Integração GastroFood',
            targetButtonPosition: 'Painel de Endpoints da API GastroFood nas Configurações da Conta',
            visualPreviewVariant: 'hub-catalog-gastrofood'
          },
          quickAction: {
            label: 'Abrir Configurações da Conta',
            route: '/settings'
          }
        }
      },
      {
        id: 'v8-7-8-bulk-resume-ai-flow-edges',
        category: 'features',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
        title: 'Retomada em Massa da IA Luna & Redirecionamento Visual de Conexões no FlowBuilder',
        description:
          'Permite reativar a IA Luna em lote nas conversas pausadas manualmente ou por intervenção humana com filtros inteligentes, além de arrastar e reconectar pontas de setas (arestas) entre blocos diretamente no editor visual do Typebot/FlowBuilder.',
        guide: {
          moduleGroup: 'typebot-flow',
          moduleLabel: 'Chat ao Vivo & Construtor de Fluxos (/flows)',
          purpose:
            'Agilizar a operação diária reativando a IA em dezenas de conversas pausadas com 1 clique e permitindo redirecionar conexões de blocos no FlowBuilder sem precisar excluir e recriar linhas.',
          whereToAccess: [
            '• No Chat ao Vivo: Menu Lateral ➔ Conversas (/chat) ➔ Botão de gestão/retomada de IA nas conversas pausadas',
            '• No Construtor de Fluxos: Menu Lateral ➔ Fluxos (/flows) ➔ Editar Fluxo ➔ Arraste a extremidade de qualquer seta conectada entre dois blocos'
          ],
          howToTest: [
            '1. Abra um fluxo existente em Fluxos (/flows) e passe o mouse sobre a ponta de uma linha conectada a um bloco.',
            '2. Arraste a extremidade da conexão para outro bloco de destino e solte para redirecionar instantaneamente.',
            '3. No Chat ao Vivo (/chat), utilize o modal de Retomada em Massa da IA para despausar atendimentos selecionados.'
          ],
          uiSnapshot: {
            screenTitle: 'Tela: Construtor de Fluxos (/flows) & Painel de Conversas (/chat)',
            contextElements: ['🔀 Arestas Reconectáveis', '🤖 Retomar IA em Massa', '🧪 Simulador ao Vivo'],
            targetButtonLabel: 'Arrastar Conexão / Retomar IA',
            targetButtonPosition: 'Canvas do FlowBuilder (/flows) e Barra de Ações do Chat (/chat)',
            visualPreviewVariant: 'typebot-poll'
          },
          quickAction: {
            label: 'Abrir Construtor de Fluxos',
            route: '/flows'
          }
        }
      },
      {
        id: 'v8-7-8-audio-vision-resilience',
        category: 'improvements',
        tag: 'MELHORIA',
        badgeColor: 'bg-blue-500/20 text-blue-300 border-blue-500/30',
        title: 'Resiliência Multimodal (Áudio, Imagem e PDF) com Fallback Flash-Lite & Cooldown',
        description:
          'Transcrição de áudios e leitura de comprovantes/imagens agora contam com cascata automática para modelos flash-lite em picos HTTP 503/timeout da API Gemini, AbortSignal estrito, cooldown temporário de modelo degradado e deduplicação de chamadas simultâneas.'
      },
      {
        id: 'v8-7-8-timeout-dedup-4layers',
        category: 'fixes',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-amber-500/20 text-amber-300 border-amber-500/30',
        title: 'Prevenção em 4 Camadas contra Mensagens Duplicadas após Aviso de Tempo Limite',
        description:
          'Preserva o clientMessageId determinístico ao restaurar o texto no campo após timeout, fecha automaticamente o alerta "Tempo Limite Esgotado" via Realtime assim que a mensagem em voo é confirmada pelo servidor e amplia a janela de deduplicação de retentativas para 3 minutos.'
      },
      {
        id: 'v8-7-8-baileys-groupcipher-lid',
        category: 'fixes',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-amber-500/20 text-amber-300 border-amber-500/30',
        title: 'Fallback GroupCipher LID/PN na Descriptografia de Mensagens de Grupo (Baileys)',
        description:
          'Evita falhas "No session found to decrypt message" em grupos quando o WhatsApp alterna o identificador do remetente entre LID e número de telefone (participantAlt), enriquecendo também os logs de rollback de transação Signal.'
      }
    ]
  },
  {
    version: '8.7.7',
    date: '2026-12-09',
    summary: 'Resolução e Estorno de Vales/Saídas por Erro Operacional na Gaveta e Detecção Automática de Sobra Compatível (App v8.7.7)',
    notes: [
      {
        category: 'features',
        title: 'Resolver / Ignorar Vales e Saídas por Erro Operacional na Gaveta',
        description:
          'Permite ignorar, marcar como Pago via Banco/OFX, marcar duplicidade ou aplicar estorno parcial diretamente em saídas/vales lançados por engano na gaveta (ex.: vale digitado que não saiu em espécie), recompondo o Saldo em Dinheiro (Sistema), a diferença do fechamento e a Conta da Equipe no BI sem apagar a fita original.',
        guide: {
          moduleGroup: 'system',
          moduleLabel: 'Conferência de Caixa',
          purpose:
            'Corrigir sobras aparentes na gaveta causadas por vales ou pagamentos digitados no PDV que não retiraram dinheiro físico da gaveta ou foram quitados via banco/PIX.',
          whereToAccess: [
            '1. Menu Lateral ➔ Conferência Caixa (/conferencia-caixa)',
            '2. No Espelho (aba [Saldo em Dinheiro]), role até [Saídas, Vales, Justificativas e Sangrias Registradas no Turno] e clique no lançamento desejado (ex.: VALE FUNC.)',
            '3. Dentro do modal [Rastreamento de origem], localize o bloco [Resolver Divergência / Estornar Saída na Gaveta] — ou use o atalho [Ignorar Saída (Erro Op.)] direto no Modo Resumido'
          ],
          howToTest: [
            '1. Abra Conferência Caixa (/conferencia-caixa) em um turno com vale/pagamento lançado que gerou sobra na gaveta.',
            '2. Clique no card do vale em [Saldo em Dinheiro] ➔ observe o diagnóstico automático de compatibilidade com a sobra e a prévia do novo saldo.',
            '3. Clique em [Ignorar Saída (Erro Operacional)] (ou [Pago via Banco / PIX]) e confirme que o Saldo em Dinheiro sobe e a diferença do caixa é resolvida (podendo usar [Desfazer Resolução] se precisar).'
          ],
          uiSnapshot: {
            screenTitle: 'Tela: Conferência Caixa (/conferencia-caixa) ➔ Saldo em Dinheiro ➔ Rastreamento de Saída',
            contextElements: [
              'Saídas, Vales e Sangrias do Turno',
              'Modal Rastreamento de Origem',
              'Resolver Divergência / Estornar Saída'
            ],
            targetButtonLabel: 'Ignorar Saída (Erro Operacional)',
            targetButtonPosition:
              'Bloco verde "Resolver Divergência / Estornar Saída na Gaveta" no modal de rastreamento de qualquer vale ou saída',
            visualPreviewVariant: 'hub-business-profile'
          },
          quickAction: {
            label: 'Abrir Conferência de Caixa',
            route: '/conferencia-caixa'
          }
        }
      },
      {
        category: 'improvements',
        title: 'Detecção Proativa de Sobra Compatível no Modo Resumido e Detalhado',
        description:
          'Quando existe sobra na gaveta compatível com algum vale ou saída do turno (ex.: +R$ 19,98 vs vale de -R$ 20,00 = 99,9%), o sistema destaca o card automaticamente e oferece resolução em 1 clique no Modo Resumido.'
      },
      {
        category: 'improvements',
        title: 'Rastro Auditável com Desfazer e Reflexo no BI / Conta da Equipe',
        description:
          'Saídas resolvidas exibem o valor original riscado + valor efetivo no card e nos modais, com botão Desfazer Resolução e dedução automática em Vales/Equipe e despesas operacionais do BI.'
      }
    ]
  },
  {
    version: '8.7.6',
    date: '2026-12-09',
    summary: 'Regra de Horário por Loja, Sugestões Automáticas de Madrugada Bancária (D+1) e Alerta de OFX Truncado antes do Fechamento (App v8.7.6)',
    notes: [
      {
        category: 'features',
        title: 'Horário de Funcionamento & Sugestões de Madrugada Bancária (D+1)',
        description:
          'Detecta automaticamente recebimentos de PIX/C6 no extrato bancário registrados na madrugada do dia seguinte (antes da abertura da loja) e os sugere como conciliação do movimento do dia D, com card dedicado "Madrugada D+1 • Delay Bancário", suporte a múltiplos pedidos tardios somados e regra configurável na Fórmula 1.',
        guide: {
          moduleGroup: 'system',
          moduleLabel: 'Conferência de Caixa',
          purpose:
            'Evitar falsas faltas no fechamento do caixa quando o banco ou maquininha registra vendas do final da noite (ex.: 22h–23h59) apenas na madrugada do dia seguinte (00h–07h30), janela impossível para estabelecimentos com abertura matinal.',
          whereToAccess: [
            '1. Menu Lateral ➔ Conferência Caixa (/conferencia-caixa)',
            '2. Para ajustar horários da loja: abra a aba [Auditor IA & Fórmula 1] ➔ card [Horário do Estabelecimento & Regra de Madrugada Bancária (D+1)]',
            '3. Para conciliar atrasos da madrugada: abra a aba [Sugestões] ➔ card [Madrugada D+1 • Delay Bancário]'
          ],
          howToTest: [
            '1. Acesse Conferência Caixa (/conferencia-caixa) e confira os horários em [Auditor IA & Fórmula 1] (ex.: Abertura 08:00, Encerramento 23:59, Fim Madrugada D+1 07:30) ➔ [Salvar Horário da Loja].',
            '2. Carregue uma sessão cujo extrato OFX ou C6 Pay possua lançamentos da madrugada D+1 correspondentes a vendas tardias do PDV.',
            '3. Na aba [Sugestões], clique em [Confirmar Vínculo D → D+1] para aceitar a correspondência entre os dias e eliminar a pendência.'
          ],
          uiSnapshot: {
            screenTitle: 'Tela: Conferência Caixa (/conferencia-caixa) ➔ Sugestões & Fórmula 1',
            contextElements: [
              'Aba Sugestões',
              'Card Madrugada D+1 • Delay Bancário',
              'Auditor IA & Fórmula 1'
            ],
            targetButtonLabel: 'Confirmar Vínculo D → D+1',
            targetButtonPosition:
              'Botão de ação no card "Madrugada D+1 • Delay Bancário" dentro da aba [Sugestões]',
            visualPreviewVariant: 'hub-business-profile'
          },
          quickAction: {
            label: 'Abrir Conferência de Caixa',
            route: '/conferencia-caixa'
          }
        }
      },
      {
        category: 'improvements',
        title: 'Alerta Preventivo de Extrato OFX Encerrado Antes do Fechamento',
        description:
          'Identifica quando o arquivo OFX anexado termina em horário anterior às últimas vendas PIX do PDV e exibe o diagnóstico preventivo (ofx_truncated_before_closing), orientando anexar o OFX contendo a madrugada D+1.'
      },
      {
        category: 'improvements',
        title: 'Configuração Persistente de Expediente & Flag 24h na Fórmula 1',
        description:
          'Permite configurar Horário de Abertura, Encerramento do Caixa, Fim Madrugada Impossível (D+1) ou modo Estabelecimento 24h por tenant, salvando as preferências como regras engine_setting sincronizadas com o motor de conciliação.'
      }
    ]
  },
  {
    version: '8.7.5',
    date: '2026-12-09',
    summary: 'Hotfix Crítico React Error #31 no Diagnóstico da Gaveta e BI Executivo (Combos, Canais Reais, Terminais & Conta Equipe) (App v8.7.5)',
    notes: [
      {
        id: 'fix-cash-drawer-diagnosis-react31-875',
        category: 'fixes',
        title: 'Hotfix Crítico: Fim do Erro de Renderização React #31 em Diagnóstico de Gaveta Negativa',
        description: 'Corrigida a falha de renderização (Minified React error #31 para objetos {code, title, detail}) nos 5 painéis da Conferência de Caixa quando o saldo do sistema fica negativo ou sem Fundo Inicial, com compatibilidade retroativa para sessões antigas e guardrail semântico TypeScript permanente.',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-rose-500/20 text-rose-300 border-rose-500/30'
      },
      {
        id: 'feat-cash-bi-combos-channels-staff-875',
        category: 'features',
        title: 'BI Executivo Avançado: Inteligência de Combos, Canais Reais, Mix por Terminal e Conta Equipe',
        description: 'Novos blocos visuais no BI Executivo do Dono e Multi-Sessão detalhando participação de Combos vs Avulsos, canais reais do PDV (Salão, GastroFood, Delivery, Totem e Pagto NP), mix de pagamentos por terminal/operador e razão consolidado de Consumo Interno & Fiado da Equipe.',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
        guide: {
          moduleGroup: 'system',
          moduleLabel: 'Conferência de Caixa • BI Executivo & Inteligência do Dono',
          purpose: 'Permitir ao gestor enxergar margem e adesão de combos, participação real de cada canal (incluindo GastroFood, Totem e Pagto NP), produtividade por terminal/caixa e histórico de consumo interno e vales/fiado por colaborador.',
          whereToAccess: [
            '1. Menu Lateral ➔ Conferência Caixa (/conferencia-caixa)',
            '2. Abra a visão [BI Executivo] do período ou o painel [Inteligência do Dono] dentro da sessão conciliada',
            '3. Role até os cards de [Inteligência de Combos], [Canais Reais de Venda], [Terminais & Mix de Pagamento] e [Conta Consumo & Fiado Equipe]'
          ],
          howToTest: [
            '1. Acesse Conferência Caixa (/conferencia-caixa) e abra uma sessão com relatório PDV Vendas + Itens Vendidos.',
            '2. Navegue até o painel de BI Executivo / Inteligência do Dono e confira os indicadores de Combos, Canais Reais e Conta Equipe sem qualquer erro de renderização.'
          ],
          uiSnapshot: {
            screenTitle: 'Tela: Conferência Caixa (/conferencia-caixa) ➔ BI Executivo / Inteligência do Dono',
            contextElements: ['Modo Resumido', 'Modo Detalhado', 'BI Executivo'],
            targetButtonLabel: 'BI Executivo',
            targetButtonPosition: 'Barra superior de modos da Conferência de Caixa (/conferencia-caixa)',
            visualPreviewVariant: 'hub-business-profile'
          },
          quickAction: {
            label: 'Abrir Conferência Caixa',
            route: '/conferencia-caixa'
          }
        }
      },
      {
        id: 'imp-cash-precision-online-pix-cascata-875',
        category: 'improvements',
        title: 'Precisão Contábil: PAGO ONLINE PIX, PAGTO NP, Reuso de Mesa (>20m) e Cascata sem Duplicar 10%',
        description: 'Refinamento contábil separando PAGO ONLINE PIX embutido na RelConferencia, classificando PAGTO NP, distinguindo reuso real de mesa (>20 min) de divisão de conta (<20 min) e evitando dupla dedução de isenção de 10% no consumo interno.',
        tag: 'MELHORIA',
        badgeColor: 'bg-sky-500/20 text-sky-300 border-sky-500/30'
      }
    ]
  },
  {
    version: '8.7.4',
    date: '2026-12-09',
    summary: 'Relatório Completo do Caixa Cego, Rastreador de Origem de Saídas/Sangrias, Diagnóstico de Gaveta Negativa (Fundo D-1) e Fix CORS WhatsApp (App v8.7.4)',
    notes: [
      {
        id: 'feat-cash-blind-close-report-card-874',
        category: 'features',
        title: 'Relatório Completo do Caixa Cego (CONTROLE, Descontos 10%, CMV Interno e Mesas Reabertas)',
        description: 'Nova seção interativa exibindo a fita completa de Fechamento & Controle: faturamento bruto/líquido, tabela CONTROLE (Sistema × Informado × Diferença), descontos por pedido com inspeção ao clicar e transferências/reaberturas de mesa com detecção de fita duplicada.',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
        guide: {
          moduleGroup: 'system',
          moduleLabel: 'Conferência de Caixa • Relatório do Caixa Cego',
          purpose: 'Dar transparência total à fita de Fechamento & Controle (.txt), destacando divergências digitadas pelo operador no PDV, remoção de 10%, custo de consumo interno e mesas reabertas antes mesmo da conciliação bancária.',
          whereToAccess: [
            '1. Menu Lateral ➔ Conferência Caixa (/conferencia-caixa)',
            '2. No Modo Resumido, role até o card [Fechamento & Controle (Fita Caixa Cego)]',
            '3. Ou no Modo Detalhado, abra a aba [Auditoria & Taxas] para visualizar e inspecionar cada item'
          ],
          howToTest: [
            '1. Abra qualquer fechamento que contenha a Fita Fechamento & Controle (.txt).',
            '2. Confira o quadro CONTROLE (Sistema × Informado) e clique em qualquer linha ou desconto para navegar direto para a categoria ou pedido no PDV.'
          ],
          uiSnapshot: {
            screenTitle: 'Tela: Conferência Caixa (/conferencia-caixa) ➔ Aba Auditoria & Taxas / Modo Resumido',
            contextElements: ['Modo Resumido', 'Espelho RelConferencia', 'Auditoria & Taxas'],
            targetButtonLabel: 'Fechamento & Controle (Caixa Cego)',
            targetButtonPosition: 'Na seção de auditoria do fechamento e abaixo dos resumos no Modo Resumido',
            visualPreviewVariant: 'hub-labels-crm'
          },
          quickAction: {
            label: 'Abrir Conferência Caixa',
            route: '/conferencia-caixa'
          }
        }
      },
      {
        id: 'feat-cash-outflow-origin-tracer-874',
        category: 'features',
        title: 'Rastreador de Origem de Saídas, Vales, Contas a Pagar e Sangrias com Vínculo OFX',
        description: 'Novo modal interativo para clicar em qualquer saída, vale de funcionário, baixa em Contas a Pagar ou sangria e rastrear sua origem nas fitas TXT, no RelConferencia, em lançamentos do extrato OFX e no histórico de caixas, permitindo salvar observações persistentes.',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
        guide: {
          moduleGroup: 'system',
          moduleLabel: 'Conferência de Caixa • Origem de Saídas & Gaveta',
          purpose: 'Eliminar dúvidas sobre quem gerou ou o que compôs uma Baixa em Contas a Pagar, Vale de Funcionário ou Sangria, cruzando com débitos OFX e mantendo notas auditáveis no rascunho na nuvem.',
          whereToAccess: [
            '1. Menu Lateral ➔ Conferência Caixa (/conferencia-caixa)',
            '2. Clique no card [Dinheiro em Gaveta] ou abra [Saldo em Dinheiro] no Espelho RelConferencia / aba [Auditoria & Taxas]',
            '3. Clique no botão [Ver origem] ou [Detalhar →] em qualquer item de saída/sangria'
          ],
          howToTest: [
            '1. Abra [Dinheiro em Gaveta] na Conferência de Caixa e clique em [Ver origem] ao lado de um Vale ou Baixa em Contas a Pagar.',
            '2. Visualize o rastreamento nos relatórios TXT/OFX, escreva uma observação e salve para persistir na nuvem.'
          ],
          uiSnapshot: {
            screenTitle: 'Tela: Conferência Caixa (/conferencia-caixa) ➔ Modal Dinheiro em Gaveta / Saídas',
            contextElements: ['Dinheiro em Gaveta', 'Passo a Passo da Gaveta', 'Saldo em Dinheiro'],
            targetButtonLabel: 'Ver origem',
            targetButtonPosition: 'Ao lado direito de cada saída, vale ou sangria nos painéis da gaveta',
            visualPreviewVariant: 'hub-account-limits'
          },
          quickAction: {
            label: 'Abrir Conferência Caixa',
            route: '/conferencia-caixa'
          }
        }
      },
      {
        id: 'feat-cash-drawer-diagnosis-d1-874',
        category: 'features',
        title: 'Diagnóstico Automático de Gaveta Negativa & Aplicação de Fundo D-1 em 1 Clique',
        description: 'O motor detecta quando o saldo esperado em dinheiro fica negativo por ausência de Fundo de Caixa Manhã (suprimento R$ 0,00), consulta automaticamente a sessão do dia anterior (D-1) e disponibiliza aplicação direta do fundo na Conferência Express, Resumida e Dinheiro em Gaveta.',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
        guide: {
          moduleGroup: 'system',
          moduleLabel: 'Conferência de Caixa • Diagnóstico da Gaveta (D-1)',
          purpose: 'Explicar na hora por que o RelConferencia gerou saldo negativo em dinheiro (ex.: turno iniciado zerado sem suprimento da manhã) e corrigir a base da gaveta em 1 clique usando o fechamento anterior.',
          whereToAccess: [
            '1. Menu Lateral ➔ Conferência Caixa (/conferencia-caixa)',
            '2. Quando o caixa estiver com Fundo Manhã zerado ou saldo negativo, observe o alerta na [Conferência Express], [Modo Resumido] ou modal [Dinheiro em Gaveta]',
            '3. Clique em [Aplicar Fundo D-1] ou ajuste manualmente o campo de Fundo de Caixa Manhã'
          ],
          howToTest: [
            '1. Abra um fechamento cujo Fundo de Caixa Manhã veio R$ 0,00 com saídas em dinheiro maiores que as vendas.',
            '2. Confira o diagnóstico automático com a sugestão do dia anterior e teste aplicar ou reverter o fundo manual.'
          ],
          uiSnapshot: {
            screenTitle: 'Tela: Conferência Caixa (/conferencia-caixa) ➔ Conferência Express / Gaveta',
            contextElements: ['Espelho RelConferencia', 'Dinheiro em Gaveta', 'Recalcular'],
            targetButtonLabel: 'Aplicar Fundo D-1',
            targetButtonPosition: 'Dentro do banner de Diagnóstico da Gaveta no Express, Resumo e Modal de Gaveta',
            visualPreviewVariant: 'hub-business-profile'
          },
          quickAction: {
            label: 'Abrir Conferência Caixa',
            route: '/conferencia-caixa'
          }
        }
      },
      {
        id: 'imp-cash-kpi-click-drilldown-874',
        category: 'improvements',
        title: 'KPIs e Cartões da Conferência de Caixa com Navegação Direta (Click-to-Drill-Down)',
        description: 'Os cartões Total Sistema (PDV), Total Real Apurado, Diferença Geral, Dinheiro em Gaveta, Taxas, Líquido Digital e Saídas passaram a abrir diretamente seus respectivos modais/abas de detalhamento.',
        tag: 'MELHORIA',
        badgeColor: 'bg-sky-500/20 text-sky-300 border-sky-500/30'
      },
      {
        id: 'fix-whatsapp-cors-idempotency-header-and-cash-props-874',
        category: 'fixes',
        title: 'Correção de CORS Preflight no Envio WhatsApp (x-idempotency-key) e Wiring de Props da Gaveta',
        description: 'Removido o header HTTP x-idempotency-key das chamadas fetch de sendNativeMessage no navegador (que sofria bloqueio de preflight CORS por não constar em allowedHeaders do gateway), mantendo a idempotência intacta via meta.clientMessageId no body JSON. Corrigido também o repasse de props no CashMirrorRowDetailPanel para Aplicar Fundo D-1 e Ver Origem.',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-amber-500/20 text-amber-300 border-amber-500/30'
      }
    ]
  },
  {
    version: '8.7.3',
    date: '2026-12-09',
    summary: 'Blindagem Anti-Duplicação de Mensagens WhatsApp com Idempotência Ponta a Ponta (App v8.7.3 • Server v8.5.2)',
    notes: [
      {
        id: 'fix-whatsapp-outbound-dedup-idempotency-873',
        category: 'fixes',
        title: 'Eliminação Definitiva de Envio Multiplicado de Mensagens no WhatsApp',
        description: 'Implementada chave de idempotência determinística ponta a ponta (clientMessageId UUID) compartilhada entre o envio HTTP (/invoke) e o fallback da fila Outbox (wa_outgoing_messages ON CONFLICT DO NOTHING), além de alinhamento de timeout cliente/servidor (20s vs 12s) e janela de graça para handshakes Signal a frio.',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-amber-500/20 text-amber-300 border-amber-500/30'
      },
      {
        id: 'fix-supabase-non-idempotent-post-retry-873',
        category: 'fixes',
        title: 'Bloqueio de Retentativas Automáticas em Inserts POST Não-Idempotentes',
        description: 'Impedido que o customFetch (navegador) e o resilientFetch (Node.js) reexecutem POSTs cegos sem cláusula on_conflict nas tabelas wa_outgoing_messages e messages durante oscilações de rede ou timeouts de leitura.',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-amber-500/20 text-amber-300 border-amber-500/30'
      },
      {
        id: 'imp-queue-processor-dedup-guard-873',
        category: 'improvements',
        title: 'Guardião Anti-Duplicação no QueueProcessor & Coalescência Single-Flight',
        description: 'Adicionado filtro em memória e banco (outbound-dedup-guard) antes do disparo Baileys no QueueProcessor e no API Gateway, suprimindo cópias de fallback mesmo de abas legadas sem bloquear múltiplos cliques humanos intencionais ou respostas após interação do cliente.',
        tag: 'MELHORIA',
        badgeColor: 'bg-sky-500/20 text-sky-300 border-sky-500/30'
      }
    ]
  },
  {
    version: '8.7.2',
    date: '2026-12-09',
    summary: 'Correção definitiva de ReferenceError na Conferência Caixa e Blindagem de Escopo TSX (App v8.7.2)',
    notes: [
      {
        id: 'fix-cash-health-dashboard-issummarymode-scope-872',
        category: 'fixes',
        title: 'Correção de Erro de Renderização (isSummaryMode is not defined) na Conferência Caixa',
        description: 'Removido bloco JSX duplicado fora de escopo em CashHealthHistoryCard (CashHealthDashboard.tsx) que causava falha ReferenceError ao abrir o histórico/resumo da Conferência de Caixa.',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-amber-500/20 text-amber-300 border-amber-500/30'
      },
      {
        id: 'fix-cash-workbench-inspectedop-scope-872',
        category: 'fixes',
        title: 'Ajuste de Escopo do Modal de Inspeção de Operação (Auditoria & Taxas)',
        description: 'Reposicionado CashOperationDetailModal dentro de CashReconciliationWorkbench em vez de CashAuditInsightsSection, eliminando ReferenceError de inspectedOp na aba Auditoria & Taxas e garantindo inspeção de pedidos em todas as abas.',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-amber-500/20 text-amber-300 border-amber-500/30'
      },
      {
        id: 'imp-cash-tsx-scope-regression-guard-872',
        category: 'improvements',
        title: 'Teste Automatizado de Escopo & TDZ TypeScript para Componentes da Conferência de Caixa',
        description: 'Adicionada verificação automatizada (cashComponentScope.test.mjs) via compilador TypeScript para barrar referências fora de escopo (TS2304/TS2448/TS2552) em todos os componentes TSX de Conferência de Caixa.',
        tag: 'MELHORIA',
        badgeColor: 'bg-sky-500/20 text-sky-300 border-sky-500/30'
      }
    ]
  },
  {
    version: '8.7.1',
    date: '2026-12-09',
    summary: 'API Externa do PDV por CNPJ + Portal do Desenvolvedor, Sincronização Multi-PC Blindada, BI Executivo & Visão do Dono e Envio de Vídeos Mobile Resiliente (App v8.7.1 • Server v8.5.0)',
    notes: [
      {
        id: 'feat-cash-pdv-api-cnpj-portal-871',
        category: 'features',
        title: 'API Externa do PDV por CNPJ & Portal do Desenvolvedor (Ingestão Automática dos 7 Relatórios)',
        description: 'Integração REST para o PDV enviar automaticamente os 7 relatórios do fechamento referenciados pelo CNPJ da loja (POST /api/v1/cash-reconciliation/pdv-ingest), gerando ou mesclando o Rascunho na Nuvem com consulta no Painel por CNPJ.',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
        guide: {
          moduleGroup: 'system',
          moduleLabel: 'Conferência de Caixa • API PDV & Portal Dev',
          purpose: 'Eliminar a importação manual diária dos 7 arquivos do PDV: o próprio sistema PDV envia os relatórios via API usando o CNPJ e a x-api-key da empresa, deixando o rascunho pronto para conciliar apenas com OFX e maquininhas.',
          whereToAccess: [
            '1. Menu Lateral ➔ Conferência Caixa (/conferencia-caixa)',
            '2. Abra uma conferência ou clique em [+ Nova Conferência]',
            '3. Na barra de arquivos, clique no botão [API PDV] ao lado de [+ Adicionar Arquivos]'
          ],
          howToTest: [
            '1. No modal "API PDV Automática & Central do Desenvolvedor", confira ou salve os 14 dígitos do CNPJ e gere a chave "x-api-key".',
            '2. Use a aba Documentação & Endpoints ou Snippets (cURL, C#, Node, Python, PHP) para testar um envio multipart para /api/v1/cash-reconciliation/pdv-ingest.',
            '3. Clique em "Consultar Envios por CNPJ" ou "Atualizar Agora" na barra de arquivos para carregar/mesclar o rascunho recebido na nuvem.'
          ],
          uiSnapshot: {
            screenTitle: 'Tela: Conferência Caixa (/conferencia-caixa) ➔ Barra de Arquivos',
            contextElements: ['+ Adicionar Arquivos', 'Gerenciar Arquivos & Checklist', 'Trocar Caixa'],
            targetButtonLabel: 'API PDV',
            targetButtonPosition: 'Na barra de arquivos da conferência, ao lado esquerdo de "+ Adicionar Arquivos"',
            visualPreviewVariant: 'hub-account-limits'
          },
          quickAction: {
            label: 'Abrir Conferência Caixa',
            route: '/conferencia-caixa'
          }
        }
      },
      {
        id: 'feat-cash-executive-bi-owner-intel-871',
        category: 'features',
        title: 'BI Executivo & Visão Estratégica do Dono (Fiscal NFC-e, Cardápio ABC, 10% Equipe & Antifraude)',
        description: 'Nova aba no Painel de Conferência Caixa dedicada à visão estratégica da operação: cobertura fiscal, engenharia de cardápio ABC por canais, radar de descontos/cancelamentos e mapa de calor horário.',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
        guide: {
          moduleGroup: 'system',
          moduleLabel: 'Conferência de Caixa • BI Executivo & Antifraude',
          purpose: 'Dar ao gestor uma leitura executiva de margem, cobertura fiscal, eficiência de canais e anomalias operacionais (cancelamentos, descontos recorrentes e horários de pico) sem precisar garimpar planilhas.',
          whereToAccess: [
            '1. Menu Lateral ➔ Conferência Caixa (/conferencia-caixa)',
            '2. Na tela inicial do Painel Executivo de Caixas, clique na aba [BI Executivo & Antifraude] ao lado de [Caixas & Rotina]',
            '3. Explore também a sub-aba interna de Inteligência do Dono durante a auditoria de qualquer caixa aberto'
          ],
          howToTest: [
            '1. Na lista inicial de Conferência Caixa, alterne para a aba [BI Executivo & Antifraude].',
            '2. Valide os indicadores consolidados de Fiscal & Cascata Real, Cardápio ABC & Canais, Equipe/10% & Antifraude e Mapa Horário.',
            '3. Abra uma conferência ativa para comparar o painel detalhado por turno.'
          ],
          uiSnapshot: {
            screenTitle: 'Tela: Conferência Caixa (/conferencia-caixa) ➔ Painel Executivo de Caixas',
            contextElements: ['Caixas & Rotina', '+ Nova Conferência'],
            targetButtonLabel: 'BI Executivo & Antifraude',
            targetButtonPosition: 'Seletor superior direito no cabeçalho do Painel Executivo de Caixas',
            visualPreviewVariant: 'hub-labels-crm'
          },
          quickAction: {
            label: 'Abrir Painel BI Executivo',
            route: '/conferencia-caixa'
          }
        }
      },
      {
        id: 'imp-video-media-upload-resilience-871',
        category: 'improvements',
        title: 'Envio Resiliente de Vídeos & Mídias Mobile (.mov/.m4v/.mkv/.3gp) e Servidor v8.5.0',
        description: 'Conversão segura de video/quicktime para video/mp4 no MessageBuilder, reconhecimento de extensões móveis no Baileys, timeout estendido de 180s na fila de envio de vídeo sem reciclar o socket e tratamento resiliente de upload no chat.',
        tag: 'MELHORIA',
        badgeColor: 'bg-sky-500/20 text-sky-300 border-sky-500/30'
      },
      {
        id: 'fix-cash-multipc-sync-draft-overwrite-871',
        category: 'fixes',
        title: 'Sincronização Multi-PC Blindada na Conferência de Caixa (Proteção Contra Rascunho Local Antigo)',
        description: 'Corrigido problema em que um PC mantinha rascunho local desatualizado em localStorage e pedia novamente relatórios já enviados de outro computador (como Rede/C6/OFX). Agora o sistema compara updated_at entre nuvem e local, aplica controle otimista de concorrência e ressincroniza ao focar a aba.',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-amber-500/20 text-amber-300 border-amber-500/30'
      }
    ]
  },
  {
    version: '8.7.0',
    date: '2026-12-08',
    summary: 'Academia de Treinamento Interativo (4 Níveis • 15 Aulas com Zoom & Prática Guiada), Selos de Módulo PDV (Delivery, Mesa, Balcão, Totem) e Deduplicação de Auditoria no Raio-X (App v8.7.0)',
    notes: [
      {
        id: 'feat-cash-interactive-training-academy-870',
        category: 'features',
        title: 'Academia de Treinamento Operacional Interativo na Conferência Caixa (15 Aulas)',
        description: 'Novo botão "🎓 Treinamento" no cabeçalho da Conferência Caixa que abre um estúdio interativo seguro em sandbox: reprodução animada com câmera Zoom-Out/Zoom-In em spotlight, cursor simulado, comparação fixa "O que você faz × O que esperar", narração opcional em voz pt-BR, prática guiada ("Sua Vez") com progresso salvo por empresa/usuário e ponte "Abrir na Tela Real".',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
        guide: {
          moduleGroup: 'system',
          moduleLabel: 'Conferência de Caixa • Academia de Treinamento Interativo',
          purpose: 'Capacitar operadores e novos usuários a dominar 100% das ferramentas da Conferência Caixa sem risco de alterar dados reais, combinando demonstrações cinematográficas e prática interativa.',
          whereToAccess: [
            '1. Menu Lateral ➔ Conferência Caixa (/conferencia-caixa)',
            '2. Na barra superior principal (visível tanto no Dashboard quanto com um caixa aberto), clique no botão "🎓 Treinamento (0/15)"',
            '3. Navegue pelos 4 níveis (Primeiros Passos, Básico, Médio e Avançado) ou pesquise por tema (ex.: pix, senha, gaveta)'
          ],
          howToTest: [
            '1. Clique em "🎓 Treinamento" no topo da Conferência Caixa.',
            '2. Assista a qualquer uma das 15 aulas acompanhando o Zoom-Out panorâmico, o Zoom-In focado e a legenda "O que você faz × O que esperar".',
            '3. Ao chegar na etapa "Sua Vez", clique no botão amarelo destacado dentro do simulador para concluir a aula e use "Abrir na Tela Real" para ir direto ao recurso no caixa.'
          ],
          uiSnapshot: {
            screenTitle: 'Tela: Conferência Caixa (/conferencia-caixa) ➔ Barra Superior Global',
            contextElements: ['☰ Abrir Menu', 'Agenda', '🕒 Trocar Caixa', '← Voltar ao Dashboard'],
            targetButtonLabel: '🎓 Treinamento (0/15)',
            targetButtonPosition: 'Topo direito do cabeçalho principal, ao lado de Agenda e Trocar Caixa',
            visualPreviewVariant: 'hub-labels-crm'
          },
          quickAction: {
            label: 'Abrir Conferência Caixa & Treinamento',
            route: '/conferencia-caixa'
          }
        }
      },
      {
        id: 'imp-cash-pdv-module-badges-870',
        category: 'improvements',
        title: 'Identificação Clara do Módulo de Venda PDV (Delivery, Mesa, Balcão e Totem)',
        description: 'Todas as listagens de conciliação (Conciliados Auto, Faltas no PDV, Sugestões, Tabela Lado a Lado, Todos do PDV, Modo Resumido e Raio-X da Operação) passaram a exibir o selo de módulo PDV correspondente, permitindo pesquisar e distinguir na hora pedidos Delivery, Mesa, Balcão ou Totem sem confundir com entradas bancárias.',
        tag: 'MELHORIA',
        badgeColor: 'bg-sky-500/20 text-sky-300 border-sky-500/30',
        guide: {
          moduleGroup: 'system',
          moduleLabel: 'Conferência de Caixa • Selos de Módulo PDV nas Conciliações',
          purpose: 'Facilitar o rastreamento rápido de vendas e divergências diferenciando imediatamente se o pedido pertence a Delivery, Mesa, Pedido Balcão ou Totem.',
          whereToAccess: [
            '1. Abra um fechamento na Conferência Caixa (/conferencia-caixa)',
            '2. No Modo Detalhado, acesse as abas "Conciliados Auto", "Faltam no Banco", "Sugestões" ou "Tabela Conciliação" (ou o card de Urgências no Modo Resumido)',
            '3. Clique em qualquer operação para abrir o Raio-X e conferir o selo do módulo no cabeçalho'
          ],
          howToTest: [
            '1. Abra uma conciliação com pedidos de Delivery, Mesa e Balcão.',
            '2. Confira que os selos coloridos de módulo aparecem apenas nos itens vindos do PDV (nunca em créditos puros do banco OFX).',
            '3. Digite "delivery", "mesa" ou "balcão" na busca da aba Conciliados Auto/Tabela para filtrar pelo módulo.'
          ],
          uiSnapshot: {
            screenTitle: 'Tela: Conciliação Detalhada (/conferencia-caixa) ➔ Linhas PDV × Banco',
            contextElements: ['[PDV]', '[PIX]', '🏦 C6 Bank', '💳 Rede / C6 Pay'],
            targetButtonLabel: '🛵 Delivery | 🍽️ Mesa | 🏪 Balcão',
            targetButtonPosition: 'Coluna PDV (Sistema) das tabelas de conciliação e cabeçalho do Raio-X',
            visualPreviewVariant: 'hub-labels-crm'
          },
          quickAction: {
            label: 'Conferir Módulos na Conferência Caixa',
            route: '/conferencia-caixa'
          }
        }
      },
      {
        id: 'fix-cash-audit-dedup-order-table-scope-870',
        category: 'fixes',
        title: 'Deduplicação de Descontos/Auditorias Repetidas no Raio-X e Escopo Pedido + Mesa',
        description: 'Eliminada a repetição múltipla de descontos de pedido no Raio-X (como ocorrências idênticas vindas de múltiplos itens vendidos no DataDivas ou entre "Desconto Casa" e planilhas de auditoria). Também corrigido o pareamento de mesas reabertas considerando tanto o número do pedido quanto o da mesa sem colidir Delivery #N com Mesa #N.',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-amber-500/20 text-amber-300 border-amber-500/30'
      }
    ]
  },
  {
    version: '8.6.9',
    date: '2026-12-08',
    summary: 'Modos Resumido & Detalhado na Conferência Caixa (com Memória do Último Salvo) + Cabeçalho Limpo Sem Redundância de Data (App v8.6.9)',
    notes: [
      {
        id: 'feat-cash-summary-vs-detailed-mode-869',
        category: 'features',
        title: 'Alternador Resumido × Detalhado na Conferência Caixa (Abre Sempre no Último Modo Salvo)',
        description: 'Agora você escolhe no topo da Conferência Caixa entre o Modo Resumido (tela clean focada apenas no veredito se o caixa bateu, quadro enxuto dos 4 canais e urgências acionáveis como gaveta, pendentes, transferências Não-PDV e sugestões) e o Modo Detalhado (auditoria minuciosa completa com pedidos PDV, espelho, taxas MDR e Fórmula 1). O último modo utilizado é salvo automaticamente.',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
        guide: {
          moduleGroup: 'system',
          moduleLabel: 'Conferência de Caixa • Modo Resumido & Detalhado',
          purpose: 'Permitir bater o caixa em segundos no dia a dia com foco absoluto no veredito e nas urgências reais, mantendo a auditoria minuciosa completa a 1 clique sempre que necessário.',
          whereToAccess: [
            '1. Menu Lateral ➔ Conferência Caixa (/conferencia-caixa)',
            '2. Abra uma conferência ou rascunho existente (ou inicie uma nova conferência)',
            '3. No canto superior direito do cabeçalho, alterne entre [⚡ Resumido] e [🔬 Detalhado]'
          ],
          howToTest: [
            '1. No Modo Resumido, valide que aparecem apenas: barra discreta de arquivos (quando 100%), veredito se bateu, resumo enxuto dos 4 canais e o bloco de Urgências (gaveta, suspeitos Não-PDV, sugestões e itens sem vínculo).',
            '2. Alterne para [🔬 Detalhado] e confira que as 6 métricas de taxas/público e todas as 8 abas minuciosas continuam intactas.',
            '3. Recarregue a página para comprovar que o sistema reabre automaticamente no último modo salvo.'
          ],
          uiSnapshot: {
            screenTitle: 'Tela: Conferência Caixa (/conferencia-caixa) ➔ Cabeçalho Superior',
            contextElements: ['☰ Abrir Menu', 'Agenda', '🕒 Trocar Caixa', '← Voltar ao Dashboard'],
            targetButtonLabel: '⚡ Resumido | 🔬 Detalhado',
            targetButtonPosition: 'Seletor segmentado no topo direito ao lado de Agenda e Trocar Caixa',
            visualPreviewVariant: 'hub-labels-crm'
          },
          quickAction: {
            label: 'Abrir Conferência Caixa',
            route: '/conferencia-caixa'
          }
        }
      },
      {
        id: 'imp-cash-dedup-date-header-compact-toolbar-869',
        category: 'improvements',
        title: 'Cabeçalho Unificado Sem Redundância de Data, "%" e Status + Barra Compacta',
        description: 'Eliminada a repetição tripla da data do caixa no cabeçalho: agora a data oficial aparece em um único ponto no card principal com loja e operador, o histórico foi condensado no botão "Trocar Caixa (N)" e ações secundárias no Modo Resumido ficam organizadas no menu "Mais".',
        tag: 'MELHORIA',
        badgeColor: 'bg-sky-500/20 text-sky-300 border-sky-500/30'
      }
    ]
  },
  {
    version: '8.6.8',
    date: '2026-12-08',
    summary: 'Identificador Inteligente de Transferências/Não-PDV no PIX, Selos Visuais (PDV × Rede × C6 × PIX), Botão Recalcular e Menu Lateral Retrátil (App v8.6.8)',
    notes: [
      {
        id: 'feat-cash-non-pdv-transfer-detector-rules-868',
        category: 'features',
        title: 'Detecção Automática & Exclusão Permanente de Transferências / Entradas Não-PDV (Express + Sugestões + Sobras)',
        description: 'A Conferência Express agora alerta logo de cara quando há créditos OFX com perfil de transferência entre contas/CNPJ (ex.: X POINT ST, empresas LTDA) e mostra quanto ficará o saldo líquido ao removê-los. Inclui botões "Não é PDV (Desconsiderar)" direto nas Sugestões e "Sempre Ignorar" com extração segura (preservando compras legítimas por QR Code no balcão).',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
        guide: {
          moduleGroup: 'system',
          moduleLabel: 'Conferência de Caixa • Filtro Não-PDV & Regras Permanentes',
          purpose: 'Evitar que transferências entre contas ou recebimentos empresariais fora do caixa inflem o PIX Real, gerem falsas sugestões de agrupamento e precisem ser ignorados manualmente todos os dias.',
          whereToAccess: [
            '1. Menu Lateral ➔ Conferência Caixa (/conferencia-caixa)',
            '2. No Espelho RelConferencia, observe o alerta âmbar "Possíveis Transferências / Entradas Não-PDV no PIX"',
            '3. Use também os botões "Não é PDV (Desconsiderar)" ou "Sempre Ignorar" dentro das abas Sugestões, Sobras no Banco ou Tabela Conciliação'
          ],
          howToTest: [
            '1. Em um caixa com entrada PIX de transferência externa (ex.: Pix recebido de X POINT ST ou razão social LTDA), veja o destaque na Conferência Express.',
            '2. Clique em "Sempre Ignorar" em uma transferência direta ("PIX RECEBIDO DE ...") para gravar na Fórmula 1 sem afetar compras pagas via "PIX QR CODE RECEBIDO DE ...".',
            '3. Confira na seção colapsável "Liquidações & Créditos Não-PDV Ignorados" que o valor sai dos totais e sugestões e pode ser restaurado a qualquer momento.'
          ],
          uiSnapshot: {
            screenTitle: 'Tela: Conferência Caixa (/conferencia-caixa) ➔ Espelho Express & Sugestões',
            contextElements: ['✓ Confirmar Vínculo', '⊗ Rejeitar', '👁 Ignorar (Não-PDV)'],
            targetButtonLabel: '🚫 Sempre Ignorar / Não é PDV (Desconsiderar)',
            targetButtonPosition: 'Alerta âmbar da Conferência Express, rodapé dos cards de Sugestão e lista de Sobras no Banco',
            visualPreviewVariant: 'hub-labels-crm'
          },
          quickAction: {
            label: 'Abrir Conferência de Caixa',
            route: '/conferencia-caixa'
          }
        }
      },
      {
        id: 'feat-cash-visual-badges-recalculate-sidebar-868',
        category: 'features',
        title: 'Selos Visuais em SVG (PDV × Rede × C6 Pay × Banco C6 × PIX), Botão Recalcular & Tela Ampla',
        description: 'Logos e selos nítidos diferenciam imediatamente o que foi "Registrado no PDV" do que "Entrou no Banco / Maquininha" em Sugestões, Tabela Lado a Lado, Sobras, Faltas e Cards de Topo. Além disso, o menu lateral fecha automaticamente ao entrar na Conferência (com botão "Abrir Menu / Fechar Menu") e o botão "Recalcular" reprocessa os relatórios já carregados sem exigir reenvio.',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
        guide: {
          moduleGroup: 'system',
          moduleLabel: 'Conferência de Caixa • Identidade Visual & Recalcular em 1 Clique',
          purpose: 'Dar leitura instantânea da origem financeira de cada lançamento, maximizar o espaço útil da tela e permitir atualizar sessões antigas com novas regras/versões sem reenviar arquivos.',
          whereToAccess: [
            '1. Entre em Conferência Caixa (/conferencia-caixa): o menu lateral recolhe automaticamente, deixando o botão "Abrir Menu" no canto superior esquerdo',
            '2. Na barra superior da conferência aberta, clique em "🔄 Recalcular" ao lado de "Salvar Rascunho"',
            '3. Abra a aba "Sugestões" ou "Tabela Conciliação" para ver os selos [PDV], [rede], [C6 Pay], [C6 Bank] e [PIX]'
          ],
          howToTest: [
            '1. Recarregue /conferencia-caixa e valide que o menu lateral inicia recolhido e pode ser reaberto/fechado pelo botão "Abrir Menu".',
            '2. Abra uma conferência antiga do histórico e clique em "Recalcular" para reavaliar categorias PDV/OFX com os arquivos já salvos.',
            '3. Na aba Sugestões, confira os dois blocos separados por seta: "Registrado no PDV" à esquerda vs logo do banco/maquininha à direita.'
          ],
          uiSnapshot: {
            screenTitle: 'Tela: Conferência Caixa (/conferencia-caixa) ➔ Cabeçalho & Sugestões',
            contextElements: ['☰ Abrir Menu', '💾 Salvar Rascunho', '✔ Fechar Caixa'],
            targetButtonLabel: '🔄 Recalcular • [PDV] ⇆ [C6 Pay / rede / PIX]',
            targetButtonPosition: 'Barra superior do fechamento e cartões comparativos nas abas Sugestões e Conciliação',
            visualPreviewVariant: 'hub-labels-crm'
          },
          quickAction: {
            label: 'Testar na Conferência Caixa',
            route: '/conferencia-caixa'
          }
        }
      },
      {
        id: 'fix-cash-live-rule-reclassification-868',
        category: 'fixes',
        title: 'Reavaliação Instantânea de Regras "ignore_ofx_memo" em Extratos Já Carregados',
        description: 'Corrigido problema onde regras "ignore_ofx_memo" salvas na Fórmula 1 só afetavam arquivos reenviados após a criação da regra; agora extratos OFX em memória ou rascunho são reclassificados automaticamente em tempo real.',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-amber-500/20 text-amber-300 border-amber-500/30'
      }
    ]
  },
  {
    version: '8.6.7',
    date: '2026-12-06',
    summary: 'Conferência Express (Sobra/Falta) no Espelho RelConferencia, Confirmação em 1 Clique & Prova PAYGO D+1 Útil no OFX (App v8.6.7)',
    notes: [
      {
        id: 'feat-cash-mirror-express-validation-867',
        category: 'features',
        title: 'Painel Conferência Express (Sobra ou Falta) com Validação das 4 Fontes e Ações em 1 Clique',
        description: 'Nova leitura expressa no topo do Espelho RelConferencia mostrando na hora se o caixa bateu, sobrou, faltou ou aguarda arquivos, com decomposição em Gaveta, Digital Líquido (Cartão + PIX) e Pendentes, detector de compensação cruzada Cartão <-> PIX e botões 1-clique "= Sistema" e "Só Sangria".',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
        guide: {
          moduleGroup: 'system',
          moduleLabel: 'Conferência de Caixa • Espelho RelConferencia Express',
          purpose: 'Permitir que o operador descubra em segundos se houve sobra ou falta real antes mesmo de conciliar cada transação manualmente, evitando falsos alarmes quando faltam relatórios das maquininhas e acelerando a confirmação de Gaveta e Pendentes.',
          whereToAccess: [
            '1. Menu Lateral Esquerdo ➔ Conferência Caixa (/conferencia-caixa)',
            '2. Carregue os arquivos do dia (ou abra um rascunho) e permaneça na primeira aba "Espelho RelConferencia"',
            '3. Observe o cartão "Conferência Express • Sobra/Falta", as 4 Pílulas de Confiabilidade e os botões inline "= Sistema" / "Só Sangria"'
          ],
          howToTest: [
            '1. Envie o movimento do PDV + OFX (sem as maquininhas) e veja o alerta automático bloqueando falso negativo em Cartões.',
            '2. Envie Rede + C6 Pay e clique no botão "= Sistema" em Pendentes (ou "Só Sangria" em Saldo em Dinheiro) para confirmar em 1 clique.',
            '3. Confira no banner de compensação quando Cartão e PIX tiverem sinais opostos e veja o saldo Digital Líquido (Cartão + PIX).'
          ],
          uiSnapshot: {
            screenTitle: 'Tela: Conferência Caixa (/conferencia-caixa) ➔ Espelho RelConferencia Express',
            contextElements: ['💰 Gaveta Contada', '💳 Maquininhas', '⚡ Extrato PIX', '📝 Pendentes = TXT'],
            targetButtonLabel: '✨ Conferência Express • = Sistema / Só Sangria',
            targetButtonPosition: 'Painel direito da aba Espelho RelConferencia acima da tabela espelho e ações inline na coluna Real',
            visualPreviewVariant: 'hub-labels-crm'
          },
          quickAction: {
            label: 'Abrir Conferência Express',
            route: '/conferencia-caixa'
          }
        }
      },
      {
        id: 'imp-cash-paygo-d1-ofx-proof-867',
        category: 'improvements',
        title: 'Prova Bancária D+1 Útil C6 Pay × PAYGO ADMINISTR no OFX (com Consolidação Sex+Sáb na Segunda)',
        description: 'Cruza automaticamente o líquido pós-MDR de cartão C6 Pay com os créditos PAYGO ADMINISTR no extrato OFX do próximo dia útil bancário (incluindo consolidação de Sexta + Sábado na Segunda-feira) e informa explicitamente quando está aguardando dia útil ou que a Rede liquida em outro banco.',
        tag: 'MELHORIA',
        badgeColor: 'bg-sky-500/20 text-sky-300 border-sky-500/30'
      },
      {
        id: 'imp-cash-mirror-mobile-ui-ux-867',
        category: 'improvements',
        title: 'Espelho RelConferencia Responsivo Mobile-First com Cards e Glassmorphism',
        description: 'Refatoração visual completa da área direita do Espelho com cards empilhados sem rolagem horizontal no celular, alvos de toque confortáveis, pílulas clicáveis de auditoria e tabela desktop refinada para leitura imediata em modo claro e escuro.',
        tag: 'MELHORIA',
        badgeColor: 'bg-sky-500/20 text-sky-300 border-sky-500/30'
      }
    ]
  },
  {
    version: '8.6.6',
    date: '2026-12-05',
    summary: 'Reorganização Inteligente de Alertas de API Externa: Janela 08h–20h BRT & Máximo 2 Alertas/Dia por Cliente (Server v8.4.8 + App v8.6.6)',
    notes: [
      {
        id: 'imp-external-api-alert-business-hours-866',
        category: 'improvements',
        title: 'Janela Exclusiva de Alertas via WhatsApp das 08h às 20h BRT (Server v8.4.8)',
        description: 'Os alertas de falha de API externa enviados ao suporte via Ronaldo-Web agora respeitam estritamente o horário comercial das 08h00 às 19h59 (America/Sao_Paulo). Ocorrências de madrugada/noite continuam gravadas em system_logs sem interromper o descanso nem consumir a cota do cliente.',
        tag: 'MELHORIA',
        badgeColor: 'bg-sky-500/20 text-sky-300 border-sky-500/30'
      },
      {
        id: 'fix-external-api-alert-daily-client-cap-866',
        category: 'fixes',
        title: 'Limite Máximo de 2 Alertas por Dia por Cliente com Memória Persistente (Server v8.4.8)',
        description: 'Reorganizada a deduplicação diária por cliente (incluindo instâncias identificadas por slug em falhas INVALID_APIKEY, mesmo entre IPs distintos ou após reinícios via hidratação na tabela messages), bloqueando disparos excessivos após o 2º alerta no dia até a virada da meia-noite BRT.',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-amber-500/20 text-amber-300 border-amber-500/30'
      }
    ]
  },
  {
    version: '8.6.5',
    date: '2026-12-05',
    summary: 'Auto-Cadastro Inteligente de Nomes PDV/IA + Blindagem Anti-Duplo Clique em Resolver & Sincronia Fiel de Tickets (Server v8.4.7 + App v8.6.5)',
    notes: [
      {
        id: 'feat-auto-customer-name-memory-865',
        category: 'features',
        title: 'Auto-Cadastro Automático de Nome de Clientes via Automações/PDV (Server v8.4.7)',
        description: 'Sempre que uma automação ou pedido PDV (DataDivas/Gastrofood) envia o nome do cliente (ex: "*Nome*: Vinicius Greco") e o contato ainda está salvo apenas como número de telefone, o servidor extrai e cadastra o nome automaticamente no contato em tempo real — ignorando blocos de entregador/motoboy e preservando nomes reais já salvos.',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
        guide: {
          moduleGroup: 'chat-header',
          moduleLabel: 'Contatos & Chat ao Vivo • Auto-Cadastro PDV/IA',
          purpose: 'Eliminar contatos salvos apenas com o telefone quando o cliente já enviou o nome anteriormente em pedidos do PDV ou automações integradas, mantendo o CRM e o atendimento da IA Luna personalizados.',
          whereToAccess: [
            '1. Menu Lateral Esquerdo ➔ Conversas (/chat) ou Contatos (/contacts)',
            '2. Abra uma conversa de cliente que recebeu comprovante de pedido automático (ex: "*Segue seu pedido* ➔ *Nome*: ...")',
            '3. O nome do cliente passa a aparecer automaticamente no cabeçalho do chat e na lista lateral sem sobrescrever nomes já editados manualmente'
          ],
          howToTest: [
            '1. Envie ou receba uma mensagem automática de pedido contendo "*Nome*: Nome do Cliente" para um contato sem nome cadastrado.',
            '2. Confira que o contato é atualizado automaticamente com o nome do comprador em tempo real (sem capturar o nome do entregador caso haja bloco "Informações do Entregador").',
            '3. Verifique que contatos já nomeados ou com nome personalizado permanecem intactos.'
          ],
          uiSnapshot: {
            screenTitle: 'Tela: Chat ao Vivo (/chat) ➔ Cabeçalho e Lista de Contatos',
            contextElements: ['👤 Nome Auto-Cadastrado', '🛵 Proteção Anti-Entregador', '⚡ Sync Realtime'],
            targetButtonLabel: '💬 Ficha do Contato',
            targetButtonPosition: 'Topo da conversa ativa e cartão do cliente na sidebar',
            visualPreviewVariant: 'chat-header-modify'
          },
          quickAction: {
            label: 'Ver Contatos no Chat',
            route: '/chat'
          }
        }
      },
      {
        id: 'imp-ticket-status-db-sync-865',
        category: 'improvements',
        title: 'Sincronização Fiel de Status e Não Lidas com o Banco de Dados',
        description: 'Corrigida a mesclagem do cache local no carregamento inicial (fetchInitialData) e abertura do histórico (loadHistoricalMessages) para que conversas já resolvidas ou lidas em outra sessão não reapareçam como tickets abertos/não lidos ao reabrir o painel.',
        tag: 'MELHORIA',
        badgeColor: 'bg-sky-500/20 text-sky-300 border-sky-500/30'
      },
      {
        id: 'fix-resolve-double-click-lock-865',
        category: 'fixes',
        title: 'Trava Anti-Duplo Clique no Botão Resolver / Reabrir (Fim do Encerramento Acidental)',
        description: 'Implementado bloqueio em voo e cooldown de 850ms após resolver ou reabrir uma conversa, evitando que cliques repetidos no botão "Resolver" atinjam o próximo ticket que assumiu o foco logo abaixo do cursor.',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-amber-500/20 text-amber-300 border-amber-500/30'
      }
    ]
  },
  {
    version: '8.6.4',
    date: '2026-12-04',
    summary: 'Leitor de PDFs & Documentos (IA ON), Carrinho Pronto com Pré-Cadastro & Orçamento PDF no WhatsApp + Resiliência Supabase (Server v8.4.6 + App v8.6.4)',
    notes: [
      {
        id: 'feat-pdf-doc-reader-cart-quote-pdf-864',
        category: 'features',
        title: 'Leitor Completo de PDFs/Documentos + Carrinho Pronto c/ Pré-Cadastro & Orçamento Oficial em PDF (Server v8.4.6)',
        description: 'A IA agora lê e extrai automaticamente fichas técnicas de monitor, cotações de frete e dados cadastrais de PDFs/DOCX/XLSX/TXT/CSV enviados no WhatsApp (exclusivamente em caixas com IA ON e conversa ativa), monta carrinhos prontos multi-item no site totem.xpointsolucoes.com.br já pré-cadastrando o cliente e gera Orçamentos Oficiais em PDF enviados direto no WhatsApp sem nunca redirecionar o cliente para "conferir preços no site".',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
        guide: {
          moduleGroup: 'chat-bubble',
          moduleLabel: 'Chat ao Vivo • Documentos PDF & Fechamento Totem Pro',
          purpose: 'Permitir que a secretária virtual compreenda fichas técnicas e cadastros enviados em PDF e conclua a venda enviando orçamento oficial em PDF ou um Carrinho Pronto no site já preenchido com os itens e dados do comprador.',
          whereToAccess: [
            '1. Menu Lateral Esquerdo ➔ Conversas (/chat)',
            '2. Selecione uma caixa com o botão "IA ON" habilitado (ex: Comercial X-Point)',
            '3. Receba um PDF técnico/cadastral do cliente ou solicite orçamento/carrinho pelo Chat ou Simulador (/settings/bots)'
          ],
          howToTest: [
            '1. Envie um PDF com medidas de monitor ou dados cadastrais/CEP em uma conversa em andamento com IA ativa.',
            '2. Confira que a IA interpreta o arquivo sem reiniciar a conversa com "Seja bem-vindo" e já aproveita CNPJ/CEP para pré-cadastrar o cliente.',
            '3. Solicite o orçamento em PDF ou o link do carrinho pronto para validar o recebimento do .pdf no WhatsApp e do link /montagem/ com os dados pré-preenchidos.'
          ],
          uiSnapshot: {
            screenTitle: 'Tela: Chat ao Vivo (/chat) ➔ Recebimento de PDF & Disparo de Orçamento',
            contextElements: ['📄 Arquivo PDF do Cliente', '🛒 Carrinho Pronto /montagem/', '📑 Orçamento PDF'],
            targetButtonLabel: '💬 Chat ao Vivo / 🤖 Closer de Vendas',
            targetButtonPosition: 'Timeline da conversa com a caixa em modo IA ON',
            visualPreviewVariant: 'chat-order-cart'
          },
          quickAction: {
            label: 'Abrir Chat ao Vivo',
            route: '/chat'
          }
        }
      },
      {
        id: 'imp-supabase-circuit-breaker-upload-resilience-864',
        category: 'improvements',
        title: 'Disjuntor Anti-Travamento Supabase & Upload Resiliente de Anexos no Chat',
        description: 'Implementado Circuit Breaker inteligente no cliente Supabase (evita rajadas de Auth Refresh quando há oscilação de rede sem travar a interface) e proteção de leitura/envio na fila de anexos (probeFileReadable + reconstrução segura de FormData).',
        tag: 'MELHORIA',
        badgeColor: 'bg-sky-500/20 text-sky-300 border-sky-500/30'
      },
      {
        id: 'fix-mid-session-greeting-pdf-400-firewall-864',
        category: 'fixes',
        title: 'Fim de Boas-Vindas no Meio da Conversa, Erro 400 em Anexos e Redirecionamento ao Site (Server v8.4.6)',
        description: 'Corrigida falha crítica de escopo no flush de mídia (reconciledMessagesForMedia), eliminada a rejeição 400 da API Gemini em anexos sem legenda, bloqueadas saudações "Seja bem-vindo" em contingência quando a sessão já está ativa e removida qualquer mensagem mandando o cliente conferir valores no configurador.',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-amber-500/20 text-amber-300 border-amber-500/30'
      }
    ]
  },
  {
    version: '8.6.3',
    date: '2026-12-04',
    summary: 'Blindagem Fail-Closed de Preços & PIX Totem Pro (Server v8.4.4 + App v8.6.3): Bloqueio Anti-Alucinação ao Vivo, Montagem Modular Peça a Peça & Selo Contingência no Chat',
    notes: [
      {
        id: 'feat-totem-fail-closed-price-pix-firewall-863',
        category: 'features',
        title: 'Trava Fail-Closed Anti-Alucinação de Preços & PIX + Configurador Modular Totem Pro (Server v8.4.4)',
        description: 'Nova camada determinística de segurança (TotemPriceFirewall) impede que os agentes de IA informem qualquer preço em R$ ou chave PIX sem validação em tempo real na API do site Totem Pro no mesmo turno. Os robôs também passaram a dominar todas as etapas do configurador: Apenas Gabinete com furação CNC grátis vs Gabinete + Kit Desmontado vs Montagem de Fábrica (+ R$ 999,00) e remoção/ajuste peça a peça (ex: remover impressora).',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
        guide: {
          moduleGroup: 'chat-bubble',
          moduleLabel: 'Autoatendimento Totem Pro • Blindagem de Preços & PIX',
          purpose: 'Garantir 100% de assertividade comercial e impedir prejuízos com valores inventados ou chaves PIX não validadas, mantendo conversa consultiva alinhada ao configurador oficial.',
          whereToAccess: [
            '1. Menu Lateral Esquerdo ➔ Configurações ➔ Robôs (/settings/bots)',
            '2. Abra a empresa X-Point Soluções e confira os agentes (Qualificador, Closer de Vendas, Recuperador)',
            '3. No Chat ao Vivo (/chat) ou Simulador de Robôs, envie solicitações sobre modelos, remoção de peças do kit ou orçamento com CEP'
          ],
          howToTest: [
            '1. Envie para a caixa Comercial X-Point uma dúvida sobre configuração (ex: "Quero gabinete de parede branco, tira a impressora do kit e faz montado para CEP 40261065").',
            '2. Confirme que a resposta diferencia Apenas Gabinete vs Kit Desmontado vs Montado de Fábrica e exibe exatamente os preços ao vivo validados no configurador + link /montagem/.',
            '3. Verifique que nenhuma chave PIX estática é enviada fora de pedidos gerados oficialmente.'
          ],
          uiSnapshot: {
            screenTitle: 'Tela: Chat ao Vivo (/chat) & Configurações ➔ Robôs (/settings/bots)',
            contextElements: ['🤖 Closer de Vendas', '🔧 IA + Sistema', '🔗 Link /montagem/...'],
            targetButtonLabel: 'Testar Simulador / Conversa Comercial X-Point',
            targetButtonPosition: 'Aba Simulador em Configurações > Robôs ou bolhas da IA no Chat ao Vivo',
            visualPreviewVariant: 'chat-bubble-star'
          },
          quickAction: {
            label: 'Abrir Robôs & Simulador I.A.',
            route: '/settings/bots'
          }
        }
      },
      {
        id: 'imp-rag-cleanup-contingency-badge-863',
        category: 'improvements',
        title: 'Saneamento Completo do RAG X-Point & Selo de Contingência + Enquadramento de Imagens no Chat',
        description: 'Removidos da base vetorial X-Point chaves PIX estáticas e valores legados divergentes; adicionada exibição dedicada do selo "Contingência" e ajuste w-fit na moldura de imagens recebidas dentro de MessageBubble.',
        tag: 'MELHORIA',
        badgeColor: 'bg-sky-500/20 text-sky-300 border-sky-500/30'
      },
      {
        id: 'fix-modular-kit-assembly-guardrail-863',
        category: 'fixes',
        title: 'Correção de Paridade no Cálculo de Montagem em Fábrica e Links Pré-Configurados (Server v8.4.4)',
        description: 'Garantido que o serviço de montagem de fábrica (+ R$ 999,00) seja considerado exclusivamente quando houver Kit selecionado (nunca em "Apenas Gabinete") e habilitado suporte completo ao parâmetro itens_removidos_do_kit e URLs ?modo=kit&kitRemovidos=...&montagem=1.',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-amber-500/20 text-amber-300 border-amber-500/30'
      }
    ]
  },
  {
    version: '8.6.2',
    date: '2026-12-03',
    summary: 'IA Multimodal Completa (Server v8.4.3 + App v8.6.2): Gemini Vision em Imagens/Anúncios, Transcrição de Áudios Humanos para o RAG, Selo de Origem (RAG/IA/Sistema) & Fim de Saudações Repetidas',
    notes: [
      {
        id: 'feat-gemini-vision-chat-images-862',
        category: 'features',
        title: 'Compreensão Visual de Fotos e Prints de Anúncios com Gemini Vision',
        description: 'A IA agora enxerga e interpreta automaticamente fotos e prints enviados no WhatsApp (como anúncios do Mercado Livre, telas e equipamentos) via Gemini 3.8 Flash, mantendo a análise visual em memória durante toda a conversa e exibindo o card expansível "Visão IA" e o botão "Analisar Imagem (IA)" direto no histórico.',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
        guide: {
          moduleGroup: 'chat-bubble',
          moduleLabel: 'Chat ao Vivo • Bolha de Imagem & Memória da IA',
          purpose: 'Garantir que a Luna IA compreenda produtos, preços, lojas e detalhes visuais em prints e fotos enviadas pelo cliente (sem respostas genéricas), além de permitir que atendentes visualizem ou analisem qualquer foto antiga em 1 clique.',
          whereToAccess: [
            '1. Menu Lateral Esquerdo ➔ Conversas (/chat)',
            '2. Abra uma conversa que contenha fotos ou prints enviados',
            '3. Abaixo da miniatura da foto, clique em "✨ Visão IA" para expandir o OCR/leitura visual ou em "✨ Analisar Imagem (IA)" caso a foto ainda não tenha sido analisada'
          ],
          howToTest: [
            '1. Envie pelo WhatsApp o print de um anúncio ou foto de equipamento/ambiente para uma caixa conectada.',
            '2. Observe na bolha da imagem no ChatBoot o card "✨ Visão IA" com os detalhes extraídos e confirme que a resposta seguinte da Luna cita exatamente o que está na foto.',
            '3. Em fotos antigas sem análise, clique em "✨ Analisar Imagem (IA)" e veja a descrição aparecer instantaneamente.'
          ],
          uiSnapshot: {
            screenTitle: 'Tela: Chat ao Vivo (/chat) ➔ Bolha de Mensagem com Imagem',
            contextElements: ['🖼️ Foto / Print do Cliente', '💬 Legenda', '⬇️ Download'],
            targetButtonLabel: '✨ Visão IA / Analisar Imagem (IA)',
            targetButtonPosition: 'Logo abaixo da imagem exibida dentro do balão de mensagem',
            visualPreviewVariant: 'chat-bubble-star'
          },
          quickAction: {
            label: 'Ir para o Chat ao Vivo',
            route: '/chat',
            chatAction: 'highlight-header'
          }
        }
      },
      {
        id: 'feat-rag-response-attribution-badge-862',
        category: 'features',
        title: 'Selo Transparente de Origem da Resposta (RAG, IA + RAG, IA + Sistema, IA)',
        description: 'Cada resposta enviada pela secretária virtual exibe agora um selo clicável ao lado do nome do agente indicando exatamente de onde veio a informação (RAG, IA + RAG, IA + Sistema ou IA), com painel expansível listando documentos RAG consultados, ferramentas executadas e contexto multimodal.',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
        guide: {
          moduleGroup: 'chat-bubble',
          moduleLabel: 'Chat ao Vivo • Auditoria de Respostas da IA & RAG',
          purpose: 'Dar transparência imediata ao gestor e ao atendente sobre quando a IA usou conhecimento do RAG, consultou ferramentas do sistema ou respondeu por modelo generativo puro, facilitando ajustes finos na base.',
          whereToAccess: [
            '1. Menu Lateral Esquerdo ➔ Conversas (/chat)',
            '2. Localize qualquer mensagem automática enviada por um agente IA (ex: Qualificador de Leads / SDR ou Luna IA)',
            '3. Clique no selo colorido ao lado do badge do bot ("RAG", "IA + RAG", "IA + Sistema" ou "IA") para abrir as fontes e ferramentas usadas'
          ],
          howToTest: [
            '1. Faça uma pergunta coberta por regra cadastrada no Playbook/RAG da caixa e outra sobre frete ou catálogo.',
            '2. Verifique o selo exibido ao lado do nome do agente IA na mensagem respondida.',
            '3. Clique no selo para conferir o nome do documento RAG, a seção correspondente e eventuais sinais de Visão IA, Áudio ou Memória.'
          ],
          uiSnapshot: {
            screenTitle: 'Tela: Chat ao Vivo (/chat) ➔ Cabeçalho do Balão do Bot',
            contextElements: ['🤖 QUALIFICADOR DE LEADS / SDR', '✓✓ Horário'],
            targetButtonLabel: '📖 RAG / IA + RAG / 🔧 IA + Sistema / ✨ IA',
            targetButtonPosition: 'Topo interno do balão enviado pela IA, logo ao lado do identificador do agente',
            visualPreviewVariant: 'chat-bubble-star'
          },
          quickAction: {
            label: 'Auditar Mensagens no Chat',
            route: '/chat',
            chatAction: 'highlight-header'
          }
        }
      },
      {
        id: 'imp-bidirectional-audio-rag-trainer-862',
        category: 'improvements',
        title: 'Transcrição de Áudios Humanos (Atendente + Cliente) e Auto-Aprendizado Contínuo no RAG (Server v8.4.3)',
        description: 'Áudios recebidos (mesmo com IA pausada) e áudios enviados por atendentes humanos (pelo app Web ou pelo aparelho WhatsApp) passam a ser transcritos automaticamente na conversa e processados pelo AutoRagTrainer (com pré-enriquecimento visual/áudio, filtro LGPD e deduplicação vetorial por caixa).',
        tag: 'MELHORIA',
        badgeColor: 'bg-sky-500/20 text-sky-300 border-sky-500/30'
      },
      {
        id: 'fix-greeting-dedup-and-price-guardrail-862',
        category: 'fixes',
        title: 'Eliminação de Saudações Repetidas na Sessão e Blindagem Contra Preços Inventados (Server v8.4.3)',
        description: 'O Turn Coordinator agora detecta quando já houve saudação na sessão ativa e remove cumprimentos duplicados caso o cliente envie novo "Bom dia", além de reforçar os guardrails de catálogo vivo/RAG para evitar alucinações de preços.',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-amber-500/20 text-amber-300 border-amber-500/30'
      }
    ]
  },
  {
    version: '8.6.1',
    date: '2026-12-02',
    summary: 'Estabilidade Global Fila Dev (Server v8.4.2 + App v8.6.1): Auditoria Anti-Flood API Gateway, Silenciamento de Oscilações/Retries 5xx no DevLogger & Correção Neural Analyze-Logs',
    notes: [
      {
        id: 'fix-devlogger-network-supabase-retry-filter-861',
        category: 'fixes',
        title: 'Fim de Falsos Erros "Failed to fetch" e "HTTP 500 em GET" Durante Retries Automáticos',
        description: 'O DevLogger agora correlaciona oscilações transitórias de rede entre window.fetch, console.error e unhandledrejection (evitando alertas vermelhos duplicados de Failed to fetch) e silencia códigos 5xx intermediários do Supabase enquanto o customFetch ainda possui orçamento de retentativa automático ativo.',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-amber-500/20 text-amber-300 border-amber-500/30'
      },
      {
        id: 'fix-analyze-logs-tenant-scope-handler-861',
        category: 'fixes',
        title: 'Correção Definitiva de ReferenceError (tenant_id / apiKey) na Análise de Logs com I.A.',
        description: 'Extraído o handler modularizado POST /v1/ai/analyze-logs no backend resolvendo tenant_id a partir do body/headers e mantendo resolvedApiKey/promptParts no escopo seguro de fallback, com envio automático de x-tenant-id pelo geminiService.',
        tag: 'CORREÇÃO CRÍTICA',
        badgeColor: 'bg-amber-500/20 text-amber-300 border-amber-500/30'
      },
      {
        id: 'imp-gateway-cooldown-gastrofood-circuitbreaker-861',
        category: 'improvements',
        title: 'API Gateway Anti-Flood (INSTANCE_DISCONNECTED/NOT_FOUND), Timeout Gastrofood & HALF_OPEN Gate (Server v8.4.2)',
        description: 'Adicionado cooldown inteligente de logs (10 min) para polling repetitivo de ERPs externos com resposta enriquecida (actionable_hint, reconnect_url e trace_id), timeout explícito (15s) no proxy GetCardapioCompleto para acionar stale-while-revalidate, silenciamento do flood de 60+ logs JIT em background e gate de requisição piloto única no GeminiCircuitBreakerManager.',
        tag: 'MELHORIA',
        badgeColor: 'bg-sky-500/20 text-sky-300 border-sky-500/30'
      }
    ]
  },
  {
    version: '8.6.0',
    date: '2026-12-01',
    summary: 'Estabilidade Crítica E2E (Server v8.4.0 + App v8.6.0): Zero Perda de Mensagens na Fila Offline, Agendamentos Resilientes, Kanbans & Importação XLSX Blindada',
    notes: [
      {
        id: 'fix-baileys-offline-batch-status-860',
        category: 'fixes',
        title: 'Fim das Mensagens Presas/Atrasadas por Lote Offline (>100) e Status Sem ACK (Backend v8.4.0)',
        description: 'O motor WhatsApp (baileys-core) agora envia ACK para stanzas de status de nível superior (<status> / CB:status), solicita automaticamente todos os lotes offline subsequentes (<offline_batch count="100"/>) até concluir o catch-up, recarrega o pool completo de pre-keys (812) e protege mensagens offline atrasadas no EventProcessor para entrega imediata em tempo real.',
        tag: 'CORREÇÃO CRÍTICA',
        badgeColor: 'bg-amber-500/20 text-amber-300 border-amber-500/30'
      },
      {
        id: 'fix-schedule-monitor-outbox-schema-860',
        category: 'fixes',
        title: 'Fallback de Agendamentos em wa_outgoing_messages e Exclusão de Quadro CRM',
        description: 'Corrigido o schema de inserção de fallback do useScheduleMonitor para alinhar com as colunas reais de wa_outgoing_messages (body, message_type, response_type, options) e ajustada a gravação de auditoria na exclusão de quadros no CrmKanban para usar tratamento try/catch compatível com PostgREST.',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-amber-500/20 text-amber-300 border-amber-500/30'
      },
      {
        id: 'imp-env-api-domain-xlsx-build-860',
        category: 'improvements',
        title: 'Suporte ao Domínio Oficial api.xpointsolucoes.com.br e Build XLSX Sem Alertas',
        description: 'Reconhecimento do domínio oficial https://api.xpointsolucoes.com.br na detecção automática do ambiente de produção (environmentService) e acesso seguro a exports CommonJS/ESM de planilhas em cashFileParsers/cashOoxmlDecrypt eliminando warnings no bundler.',
        tag: 'MELHORIA',
        badgeColor: 'bg-sky-500/20 text-sky-300 border-sky-500/30'
      }
    ]
  },
  {
    version: '8.5.9',
    date: '2026-12-01',
    summary: 'Conferência de Caixa 100%: Corte UTC 21h C6 Pay, Agenda Cross-Dias com Abatimento Parcial, Coerência N:1 e Roteiro Saúde do Caixa',
    notes: [
      {
        id: 'feat-cash-agenda-cross-day-partial-859',
        category: 'features',
        title: 'Agenda Financeira Cross-Dias com Abatimento Parcial e Associação Livre',
        description: 'Documente falhas de pagamento ("Em Espera") ou compras sem nota/cupom fiscal e acompanhe em todos os caixas até quitar. Nos fechamentos seguintes, o motor detecta recebimentos 1:1, divididos 2:1 e até sobras embutidas em pagamentos mistos (ex.: R$ 108,00 = venda de R$ 36,00 do dia + R$ 72,00 da Agenda), abatendo parcialmente via partial_agenda_deduction sem apagar a venda de hoje e permitindo associar manualmente qualquer sobra no modal Baixar.',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
        guide: {
          moduleGroup: 'system',
          moduleLabel: 'Conferência de Caixa • Agenda Cross-Dias & Baixa Parcial',
          purpose: 'Rastrear pagamentos de clientes em espera e notas fiscais pendentes entre diferentes dias, conciliando automaticamente ou manualmente inclusive quando o pagamento cai somado a uma compra do dia.',
          whereToAccess: [
            '1. Menu Lateral Esquerdo ➔ Conferência Caixa (/conferencia-caixa)',
            '2. Na barra superior clique em "📅 Agenda" ou use o botão "Em Espera / Nota Depois" em qualquer pendência',
            '3. Em outro dia, clique em "Confirmar Abatimento (Parcial)" na sugestão Cross-Dias ou em "Baixar" e marque o recebimento do caixa'
          ],
          howToTest: [
            '1. Abra /conferencia-caixa e clique em "Agenda" para cadastrar ou localizar uma pendência em espera.',
            '2. No caixa em que o cliente pagou junto com um consumo do dia, selecione o recebimento na aba Baixar.',
            '3. Marque a opção "Recebimento misto: abater apenas o valor da pendência" e confirme para zerar a diferença sem remover a venda do dia.'
          ],
          uiSnapshot: {
            screenTitle: 'Tela: Conferência Caixa (/conferencia-caixa) ➔ Banner & Modal Agenda Cross-Dias',
            contextElements: ['🔄 Salvar Rascunho', '✔ Fechar Caixa', '📊 Saúde do Caixa'],
            targetButtonLabel: '📅 Agenda • Baixar / Abater Parcial',
            targetButtonPosition: 'Topo direito da Conferência de Caixa e cards de sugestão na aba Tabela/Sugestões',
            visualPreviewVariant: 'hub-labels-crm'
          },
          quickAction: {
            label: 'Abrir Conferência de Caixa',
            route: '/conferencia-caixa'
          }
        }
      },
      {
        id: 'feat-cash-health-roadmap-859',
        category: 'features',
        title: 'Botão Interativo Saúde do Caixa (Roteiro 100%) e Fechamento Forçado com Aviso',
        description: 'Clicar no card "Saúde do Caixa" abre o roteiro passo a passo explicando cada ponto pendente para alcançar 100%, com links diretos para resolver sugestões, sobras, faltas ou gaveta e opção auditada de forçar 100% preservando Sobra/Falta real com indicador pulsante.',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
        guide: {
          moduleGroup: 'system',
          moduleLabel: 'Conferência de Caixa • Termômetro Saúde do Caixa',
          purpose: 'Orientar o conferente com dicas acionáveis sobre exatamente o que falta resolver para atingir 100% na conciliação ou concluir com sobra/falta justificada.',
          whereToAccess: [
            '1. Menu Lateral Esquerdo ➔ Conferência Caixa (/conferencia-caixa)',
            '2. Importe ou abra um fechamento salvo',
            '3. Clique diretamente no card superior direito "Saúde do Caixa (Resolver >)"'
          ],
          howToTest: [
            '1. Em um caixa com saúde abaixo de 100%, clique no card "Saúde do Caixa".',
            '2. Confira a decomposição da pontuação (diferença %, sugestões, faltas, sobras) e execute as ações sugeridas.'
          ],
          uiSnapshot: {
            screenTitle: 'Tela: Conferência Caixa (/conferencia-caixa) ➔ Cabeçalho Financeiro',
            contextElements: ['Total Sistema (PDV)', 'Total Real Apurado', 'Diferença Geral'],
            targetButtonLabel: '📈 Saúde do Caixa (Resolver >)',
            targetButtonPosition: 'Card à direita no resumo superior da Conferência de Caixa',
            visualPreviewVariant: 'hub-account-limits'
          },
          quickAction: {
            label: 'Ir para Saúde do Caixa',
            route: '/conferencia-caixa'
          }
        }
      },
      {
        id: 'imp-cash-utc-cutoff-multi-day-859',
        category: 'improvements',
        title: 'Isolamento Automático de Corte UTC 21h C6 Pay e Blindagem de Relatórios Multi-Dias',
        description: 'O motor identifica automaticamente terminais C6 Pay que viram a data contábil às 21h00 BRT (00h00 UTC), aprende esses PDCs no perfil da empresa e isola lançamentos de ontem (>= 21h) sem remover vendas locais noturnas. Também bloqueia arquivos duplicados idênticos e deduplica transações sobrepostas entre extratos de 7 dias.',
        tag: 'MELHORIA',
        badgeColor: 'bg-sky-500/20 text-sky-300 border-sky-500/30'
      },
      {
        id: 'fix-cash-drawer-n1-coherence-859',
        category: 'fixes',
        title: 'Coerência da Gaveta em N:1, Soma swappedToDigitalCents e Rodapé de Adquirentes',
        description: 'Bloqueado falso agrupamento N:1 com vendas em Dinheiro quando a gaveta fechou sem falta ou quando há pedido fechado > 45 min após a passagem do cartão; somadas trocas de Dinheiro em vínculos manuais/N:1 no resumo da gaveta e corrigido o rodapé Rede + C6 Pay para considerar apenas lançamentos ativos.',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-amber-500/20 text-amber-300 border-amber-500/30'
      }
    ]
  },
  {
    version: '8.5.8',
    date: '2026-11-30',
    summary: 'Autoatendimento Comercial 24/7 com Concierge Totem Pro Ao Vivo, Robôs B2B + RAG Canônico, Diagnóstico de Rede Externa e Credenciais no ConectaZap',
    notes: [
      {
        id: 'feat-totem-pro-24x7-sync-858',
        category: 'features',
        title: 'Concierge Totem Pro Ao Vivo 24/7 e Botão Sincronizar Totem Pro RAG',
        description: 'Empresas de autoatendimento B2B/Software (como X-Point Soluções) agora atendem 24 horas por dia com ferramentas nativas conectadas ao vivo em totem.xpointsolucoes.com.br: preços PIX e Cartão 10x em tempo real, frete por CEP, links compartilháveis /montagem e pedidos/rastreio direto no WhatsApp. Na tela Configurações > Robôs, o botão Sincronizar Totem Pro RAG indexa todo o catálogo oficial no RAG Híbrido em 1 clique.',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
        guide: {
          moduleGroup: 'system',
          moduleLabel: 'Configurações > Robôs • Integração Totem Pro & RAG',
          purpose: 'Manter a equipe de I.A. comercial 100% sincronizada com preços, modelos, cores, frete por CEP e links compartilháveis de https://totem.xpointsolucoes.com.br para fechar vendas 24/7 no WhatsApp.',
          whereToAccess: [
            '1. Menu Lateral Esquerdo ➔ Configurações ➔ Robôs (/settings/bots)',
            '2. Na barra superior da aba Robôs, visualize os botões de ação à direita',
            '3. Clique no botão verde "🔄 Sincronizar Totem Pro RAG" para atualizar os valores ao vivo no banco vetorial',
            '4. Abra a aba Simulador para testar perguntas como "Quanto custa o gabinete" ou cotação com CEP'
          ],
          howToTest: [
            '1. Acesse /settings/bots na empresa X-Point Soluções.',
            '2. Clique em "Sincronizar Totem Pro RAG" e aguarde a confirmação dos blocos indexados.',
            '3. Envie no Simulador ou WhatsApp Comercial: "Quanto custa o gabinete?" fora do horário presencial e confira os preços ao vivo com link do configurador 3D.'
          ],
          uiSnapshot: {
            screenTitle: 'Tela: Configurações > Robôs (/settings/bots) ➔ Barra de Ações Superior',
            contextElements: ['🔍 Pesquisar robôs', '💡 Sugestões de Especialistas', '+ Criar do Zero'],
            targetButtonLabel: '🔄 Sincronizar Totem Pro RAG',
            targetButtonPosition: 'Barra superior direita da listagem de Agentes com I.A. (RAG)',
            visualPreviewVariant: 'chat-order-cart'
          },
          quickAction: {
            label: 'Abrir Robôs e RAG (Totem Pro)',
            route: '/settings/bots'
          }
        }
      },
      {
        id: 'feat-external-api-diagnostics-credentials-858',
        category: 'features',
        title: 'Credenciais Diretas (ID e Chave API) + Diagnóstico de Rede Externa na Estação do Cliente',
        description: 'Exibição prática com ocultar/copiar do ID da Instância e Chave de API no Gestor de Instâncias e ConectaZap, além de sonda de diagnóstico de rede (/message/probe + /api/client-diagnostic + /api/v1/public/client-report) que identifica falhas isoladas na estação do cliente (TLS/firewall/upload lento/apikey removida), registra nos Logs do sistema e dispara alerta para o Suporte.',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
        guide: {
          moduleGroup: 'system',
          moduleLabel: 'ConectaZap & Gestor de Instâncias • Credenciais e Sonda de Rede',
          purpose: 'Permitir que integradores e ERPs acessem o ID da Instância e Chave de API sem atrito e diagnostiquem imediatamente quando uma falha de envio ocorre na rede/máquina local do cliente.',
          whereToAccess: [
            '1. Menu Lateral ➔ Instâncias ou link direto ConectaZap (/connect/:id)',
            '2. No card Credenciais da Instância (API), utilize o olho/copiar para pegar UUID e Chave sk_inst_...',
            '3. Em Instâncias > Botão "🔑 API" ou Logs, utilize o Teste de Rede do Cliente / Sonda Externa'
          ],
          howToTest: [
            '1. Abra o Gestor de Instâncias ou a página ConectaZap de uma instância.',
            '2. Copie o ID da Instância e revele a Chave de API para validar a exibição.',
            '3. Execute a Sonda / Teste de Envio e confira o diagnóstico de latência e alcance nos Logs.'
          ],
          uiSnapshot: {
            screenTitle: 'Tela: Instâncias & ConectaZap ➔ Painel de Credenciais e Logs',
            contextElements: ['🔌 Reconectar', '🔑 API', '🖥️ Logs'],
            targetButtonLabel: '📋 Copiar ID & Chave de API / Testar Rede',
            targetButtonPosition: 'Card de Credenciais no ConectaZap e painel API/Logs da Instância',
            visualPreviewVariant: 'hub-instance-profile'
          },
          quickAction: {
            label: 'Abrir Gerenciador de Instâncias',
            route: '/instances'
          }
        }
      },
      {
        id: 'imp-b2b-orchestrator-routing-canonical-rag-858',
        category: 'improvements',
        title: 'Orquestração B2B Inteligente, Prioridade Canônica no Hybrid RAG 2.0 e Simulador Livre de Viés',
        description: 'Orquestrador (produção e simulador) agora roteia por intenção comercial real entre SDR, Closer de Vendas, Recuperador, Agendador e Pós-Venda, injeta chunks canônicos de catálogo com prioridade no Hybrid RAG 2.0 e removeu instruções de hamburgueria do simulador em tenants não alimentícios.',
        tag: 'MELHORIA',
        badgeColor: 'bg-sky-500/20 text-sky-300 border-sky-500/30'
      },
      {
        id: 'fix-24x7-self-service-no-closed-shutdown-858',
        category: 'fixes',
        title: 'Fim do Bloqueio por Horário Fechado e Unificação de Marca em Operações 24/7',
        description: 'Corrigida a diretriz de empresa fechada que interrompia orçamentos comerciais noturnos/finais de semana e removida a persona fixa "Luna" em operações B2B não alimentícias, garantindo atendimento consultivo contínuo 24h.',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-amber-500/20 text-amber-300 border-amber-500/30'
      }
    ]
  },
  {
    version: '8.5.7',
    date: '2026-11-30',
    summary: 'Blindagem do ConectaZap (QR e Código de 8 Dígitos) e Correção do Teste de Envio',
    notes: [
      {
        type: 'fixes',
        title: 'Estabilização do Pareamento por Código de 8 Dígitos',
        description: 'Credenciais provisórias geradas antes da confirmação no celular não travam mais a sessão como autenticada nem geram falso erro 409 ao solicitar um novo código; a alternância do QR para o código de 8 dígitos também reinicia o socket de forma limpa.'
      },
      {
        type: 'fixes',
        title: 'Correção do Teste de Envio Direto e Rotas Standalone no ConectaZap',
        description: 'O disparo de teste no painel ConectaZap agora aponta para a rota /message/sendText/:instance no nó ativo da instância e preserva o código de 8 dígitos durante o polling.'
      },
      {
        type: 'improvements',
        title: 'Recuperação Clara pós-Expiração de QR Code',
        description: 'Exibição clara de causa ao expirar o QR (408) com botão direto para gerar novo código e feedback imediato ao verificar QR ativo sem reiniciar o socket.'
      }
    ]
  },
  {
    version: '8.5.6',
    date: '2026-11-30',
    summary: 'Isolamento Multi-Caixa contra Falsa Pausa da IA e Fim da Interceptação Prematura entre Instâncias',
    notes: [
      {
        type: 'fixes',
        title: 'Isolamento Estrito da Pausa Humana por Caixa (Multi-Inbox)',
        description: 'Corrigido o vazamento de pausa humana quando o mesmo cliente (contato compartilhado na empresa) interage em mais de uma caixa WhatsApp: a memória e o banco de dados não contaminam mais outras caixas da empresa com pausa temporária.'
      },
      {
        type: 'fixes',
        title: 'Fim do Bloqueio de Mensagens entre Caixas Próprias (Dual-Routing) e Deduplicação Segura',
        description: 'O roteamento interno não injeta mais mensagens antecipadas como se fossem resposta humana na caixa vizinha antes do recebimento real pelo Baileys, e mensagens duplicadas não sobrescrevem mais o estado da conversa.'
      },
      {
        type: 'improvements',
        title: 'Transferência Humana Pós-Envio e Blindagem do Double-Check',
        description: 'Quando a IA realiza transferência humana (Escalar_humano ou texto de encaminhamento), a conversa só é pausada após o envio confirmado da despedida, evitando o descarte da própria resposta no Double-Check.'
      }
    ]
  },
  {
    version: '8.5.5',
    date: '2026-11-30',
    summary: 'Correção Definitiva contra Pausa Automática Indevida da IA/Typebot e Isolamento Estrito de Nicho e RAG por Caixa/Empresa',
    notes: [
      {
        id: 'fix-auto-pause-prevention-engine-855',
        category: 'fixes',
        title: 'Prevenção Definitiva contra Falsa Pausa Automática em IA e Typebot',
        description: 'Corrigida a pausa automática que tratava AutoPin (pinInChatMessage), frames protocolMessage/pollUpdateMessage/senderKeyDistributionMessage e ecos rápidos do Baileys como se fossem mensagens de operador humano. Agora todos os disparos da IA, Typebot, AutoPin, Outbox, VoucherEngine, API Gateway e ACK 463 pré-registram messageId antes do envio no socket e contam com fallback em banco antes de pausar o robô.',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-amber-500/20 text-amber-300 border-amber-500/30'
      },
      {
        id: 'fix-tenant-niche-isolation-capabilities-855',
        category: 'fixes',
        title: 'Isolamento Estrito de Capacidades de Nicho e RAG (Fim de Vazamento Gastronomia)',
        description: 'Empresas de software/serviços (como X-Point Soluções) não herdam mais ferramentas, prompts de cardápio/delivery nem endpoints GastroFood ao responder ou treinar RAG. O modal de criação/edição de robôs (BotModal) também inicializa enabled_endpoints respeitando a categoria da empresa.',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-amber-500/20 text-amber-300 border-amber-500/30'
      },
      {
        id: 'imp-outbound-dispatch-registry-ttl-855',
        category: 'improvements',
        title: 'Pré-Registro Síncrono de Disparos e Suporte a deviceSentMessage Humano',
        description: 'Novo módulo outbound-dispatch-registry centraliza geração antecipada de messageId, TTL estendido de 300s para deduplicação multi-worker e desempacotamento de deviceSentMessage garantindo pausa humana apenas quando um atendente real envia mensagem pelo CRM ou aparelho.',
        tag: 'MELHORIA',
        badgeColor: 'bg-sky-500/20 text-sky-300 border-sky-500/30'
      }
    ]
  },
  {
    version: '8.5.4',
    date: '2026-11-30',
    summary: 'Controle Visível da IA por Caixa no Chat, Alerta e Liberação do Modo Sandbox em 1 Clique e Correção Automática de Auto-Resposta dos Bots',
    notes: [
      {
        id: 'feat-sandbox-alert-inbox-header-ai-854',
        category: 'features',
        title: 'Controle de IA no Cabeçalho do Chat com I.A Individual ON e Alerta Sandbox (Só Teste)',
        description: 'Mesmo com o Robô I.A global pausado no topo, o botão I.A / Pausada / I.A Off agora permanece visível no cabeçalho das conversas pertencentes a uma caixa com IA ON. Além disso, caixas com filtro bot_test_numbers exibem o selo 🧪 Só Teste na barra lateral e banner no topo do chat com botão de liberação imediata em 1 clique.',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
        guide: {
          moduleGroup: 'chat-header',
          moduleLabel: 'Cabeçalho da Conversa & Barra Lateral • IA por Caixa e Sandbox',
          purpose: 'Garantir visibilidade total quando uma caixa com IA individual ativa estiver restrita a números de teste (Sandbox) ou pausada por atendimento humano, permitindo retomar a IA ou liberar para todos os clientes em 1 clique.',
          whereToAccess: [
            '1. Menu Lateral Esquerdo ➔ Lista de Caixas de Entrada: observe o selo "🤖 IA ON" e, caso exista filtro Sandbox, o selo âmbar "🧪 Só Teste"',
            '2. Abra qualquer conversa dessa caixa no Chat ao Vivo (/chat)',
            '3. Use o botão "I.A. Off / Pausada" no cabeçalho da conversa para retomar o atendimento automático ou clique em "Liberar p/ Todos" no alerta Sandbox'
          ],
          howToTest: [
            '1. Mantenha o switch global do Robô I.A desligado e ative uma caixa individualmente no menu (⋮) da barra lateral.',
            '2. Abra uma conversa dessa caixa em /chat e verifique que o botão de estado da I.A aparece normalmente no topo.',
            '3. Se a caixa tiver números de teste configurados, clique no selo "🧪 Só Teste" ou no banner de alerta para confirmar a liberação para todos os contatos.'
          ],
          uiSnapshot: {
            screenTitle: 'Tela: Chat ao Vivo (/chat) ➔ Cabeçalho Superior & Barra de Caixas',
            contextElements: ['🤖 IA ON (na linha do telefone)', '🧪 Só Teste (se Sandbox)', 'Recursos'],
            targetButtonLabel: '👆 Clique Aqui: I.A. Off / Liberar p/ Todos',
            targetButtonPosition: 'Topo direito da conversa aberta (ao lado de Recursos) e abaixo do cabeçalho quando em Modo Sandbox',
            visualPreviewVariant: 'chat-header-modify'
          },
          quickAction: {
            label: 'Abrir Chat ao Vivo',
            route: '/chat',
            chatAction: 'highlight-header'
          }
        }
      },
      {
        id: 'imp-sidebar-inbox-ai-badge-layout-cache-854',
        category: 'improvements',
        title: 'Badge 🤖 IA ON Reposicionado na Barra Lateral e Sincronização de Config em 15s',
        description: 'O selo 🤖 IA ON / IA OFF agora fica posicionado na linha de status/telefone da caixa de entrada evitando sobreposição com o menu (⋮) e com o contador de mensagens não lidas, além de remover a seleção automática total do telefone e reduzir o TTL de cache do motor para 15s.',
        tag: 'MELHORIA',
        badgeColor: 'bg-sky-500/20 text-sky-300 border-sky-500/30'
      },
      {
        id: 'fix-auto-reply-activation-sandbox-guard-854',
        category: 'fixes',
        title: 'Ativação Automática de Auto-Resposta nos Bots e Proteção de Pausa Humana no Sandbox',
        description: 'Novos bots passam a nascer com autoReply habilitado e a ativação de switches de bot ou de IA por caixa garante autoReply e bot_active ativos automaticamente. No servidor, o modo Sandbox libera testes respeitando pausas manuais ativas de atendentes.',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-amber-500/20 text-amber-300 border-amber-500/30'
      }
    ]
  },
  {
    version: '8.5.3',
    date: '2026-11-29',
    summary: 'Ativação Individual do Robô I.A por Caixa de Entrada, Menu Flutuante Anti-Corte com Fixar no Topo em Destaque e Botão Agendar ao Lado de Anotação CRM',
    notes: [
      {
        id: 'feat-per-inbox-ai-override-853',
        category: 'features',
        title: 'Ativar ou Pausar o Robô I.A Individualmente por Caixa de Entrada',
        description: 'Agora é possível manter o Robô I.A pausado globalmente no topo e ativá-lo exclusivamente para uma caixa específica (ou pausar apenas uma caixa mantendo as demais ativas) diretamente pelo menu de 3 pontinhos (⋮) da caixa na barra lateral, com indicador "🤖 IA ON / IA OFF" ao vivo.',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
        guide: {
          moduleGroup: 'system',
          moduleLabel: 'Barra Lateral Esquerda • Controle de IA por Caixa de Entrada',
          purpose: 'Permitir que a empresa ative o atendimento automático por IA em apenas uma caixa específica (ex.: Comercial ou Delivery) mesmo quando o switch geral do Robô I.A no topo estiver pausado.',
          whereToAccess: [
            '1. Menu Lateral Esquerdo ➔ Todas as conversas (lista de Caixas de Entrada)',
            '2. Passe o mouse sobre a caixa desejada (ex.: Comercial X-Point) e clique nos 3 pontinhos (⋮)',
            '3. No topo do menu da caixa, clique em "🤖 Ativar Robô I.A nesta Caixa" (ou clique direto no badge "🤖 IA ON" na linha da caixa)'
          ],
          howToTest: [
            '1. Com o switch geral "Robô I.A" pausado no topo, clique nos 3 pontinhos (⋮) de uma caixa de entrada.',
            '2. Clique em "Ativar Robô I.A nesta Caixa" e verifique que o badge verde "🤖 IA ON" aparece ao lado do nome da caixa e o card superior indica "1 caixa(s) ON".'
          ],
          uiSnapshot: {
            screenTitle: 'Barra Lateral Esquerda ➔ Menu (⋮) da Caixa de Entrada',
            contextElements: ['🤖 Robô I.A (Topo)', '📱 Lista de Caixas de Entrada', '🧠 Sincronizar Conversas no RAG'],
            targetButtonLabel: '👆 Clique Aqui: 🤖 Ativar Robô I.A nesta Caixa',
            targetButtonPosition: 'Primeiro botão no topo do menu de opções (⋮) de qualquer caixa de entrada',
            visualPreviewVariant: 'hub-instance-profile'
          },
          quickAction: {
            label: 'Ir para o Chat e Caixas',
            route: '/chat'
          }
        }
      },
      {
        id: 'imp-contact-menu-portal-pin-top-schedule-tab-853',
        category: 'improvements',
        title: 'Menu de Contato Flutuante Anti-Corte ("Fixar no Topo" em Destaque) e Botão "Agendar" ao Lado de "Anotação CRM"',
        description: 'O menu (⋮) da lista de contatos agora abre via Portal flutuante com ajuste inteligente de tela para nunca cortar a opção "Fixar no topo" em buscas filtradas. Além disso, o botão "Agendar" foi posicionado ao lado de "Anotação CRM" na barra superior de modos do chat.',
        tag: 'MELHORIA',
        badgeColor: 'bg-sky-500/20 text-sky-300 border-sky-500/30'
      },
      {
        id: 'fix-remove-inline-formatting-bar-composer-853',
        category: 'fixes',
        title: 'Campo de Digitação do WhatsApp Limpo (Sem Barra Automática de Formatação)',
        description: 'Removido o cabeçalho de pré-visualização "Formatação ativa para envio no WhatsApp Real (Editar / Formatado)" ao digitar ou colar textos com múltiplas linhas, mantendo o campo de texto 100% fluido.',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-amber-500/20 text-amber-300 border-amber-500/30'
      }
    ]
  },
  {
    version: '8.5.2',
    date: '2026-11-29',
    summary: 'Agendamento de Mensagens WhatsApp (Horário Comercial), Telemetria em Tempo Real 50x mais Rápida no RAG (Camadas 8–10) e Memória Automática de Endereços de Entrega no Robô IA',
    notes: [
      {
        id: 'feat-scheduled-whatsapp-messages-business-hours-852',
        category: 'features',
        title: 'Agendamento de Mensagens WhatsApp com Governança de Horário Comercial',
        description: 'Selecione um contato, digite a mensagem e escolha o dia e a hora exatos para o disparo automático. Inclui atalhos de 1 clique ("Próximo Horário Comercial 08:30", "Amanhã à Tarde 14:00", "Próxima Segunda 08:30"), proteção automática para enviar apenas em horário comercial (Seg–Sex, 08h às 18h), barra ao vivo na conversa com contagem regressiva ("Enviar Agora", "Editar", "Cancelar") e integração direta com a Agenda Interna.',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
        guide: {
          moduleGroup: 'chat-composer',
          moduleLabel: 'Chat ao Vivo & Agenda Interna • Disparo Programado WhatsApp',
          purpose: 'Permitir que a equipe programe mensagens fora do expediente (à noite ou fim de semana) ou lembretes comerciais para serem disparados automaticamente apenas dentro do horário comercial do cliente.',
          whereToAccess: [
            '1. Menu Lateral Esquerdo ➔ Conversas (/chat) ➔ Selecione qualquer contato',
            '2. Digite sua mensagem na barra inferior do WhatsApp e clique no botão "⏰ Agendar" ao lado do botão Enviar (ou clique no clipe 📎 ➔ "Agendar Mensagem")',
            '3. Alternativa: Menu Lateral Esquerdo ➔ Agenda Interna (/schedule) ➔ Clique em "Agendar Msg WhatsApp"'
          ],
          howToTest: [
            '1. Abra uma conversa no Chat (/chat), digite uma mensagem de teste e clique no botão "⏰ Agendar" ao lado do botão de enviar.',
            '2. Escolha um atalho de Horário Comercial (ex.: Amanhã às 08:30) ou defina dia/hora personalizados e clique em "Confirmar Agendamento".',
            '3. Veja a barra de contagem regressiva acima do campo de digitação com opções para "Enviar Agora", "Editar" ou "Cancelar".'
          ],
          uiSnapshot: {
            screenTitle: 'Tela: Chat ao Vivo (/chat) ➔ Barra Inferior de Digitação WhatsApp',
            contextElements: ['📎 Opções de Envio', '✍️ Campo de Mensagem WhatsApp', '✨ Assistente IA', '📤 Botão Enviar'],
            targetButtonLabel: '👆 Clique Aqui: ⏰ Agendar',
            targetButtonPosition: 'Canto inferior direito da barra de mensagem do WhatsApp (ao lado do botão Enviar)',
            visualPreviewVariant: 'hub-quick-replies'
          },
          quickAction: {
            label: 'Ir para o Chat ao Vivo (Testar Agendamento)',
            route: '/chat',
            chatAction: 'highlight-composer'
          }
        }
      },
      {
        id: 'feat-ai-contact-address-memory-auto-harvest-852',
        category: 'features',
        title: 'Memória Inteligente de Endereços de Entrega no Robô IA (Confirmação em 1 Pergunta)',
        description: 'O Robô IA agora consulta e memoriza automaticamente o endereço completo do cliente (Rua, Número, Complemento, Bairro, Cidade, CEP e Referência/Interfone). Quando o cliente já possui endereço cadastrado e escolhe Entrega, a IA apenas confirma o endereço existente em vez de pedir CEP e número tudo de novo.',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
        guide: {
          moduleGroup: 'chat-bubble',
          moduleLabel: 'Robô IA & Cadastro de Contatos • Memória Automática de Endereço',
          purpose: 'Eliminar o retrabalho do cliente fiel ter que digitar CEP, número e complemento em todo pedido de delivery, acelerando o fechamento de vendas no WhatsApp.',
          whereToAccess: [
            '1. Menu Lateral Esquerdo ➔ Contatos (/contacts) ou Conversas (/chat)',
            '2. O endereço completo fica visível na ficha do contato e é injetado automaticamente no contexto do Robô IA durante o atendimento',
            '3. Sempre que um cliente informar um novo CEP/número/complemento no chat, o sistema salva automaticamente na ficha dele para os próximos pedidos'
          ],
          howToTest: [
            '1. Envie uma mensagem de pedido de entrega a partir de um cliente com endereço já salvo.',
            '2. Verifique que a IA pergunta apenas "Posso confirmar a entrega no seu endereço cadastrado (...) ou prefere entregar em outro endereço?".'
          ],
          uiSnapshot: {
            screenTitle: 'Tela: Chat ao Vivo (/chat) ➔ Atendimento Automático do Robô IA',
            contextElements: ['🤖 LUNA PEDIDO', '📍 Endereço Memorizado na Ficha', '✅ Confirmação Rápida de Delivery'],
            targetButtonLabel: '👆 Automático no Chat: Confirmação de Endereço',
            targetButtonPosition: 'Fluxo de conversa do Robô IA quando o cliente escolhe Entrega',
            visualPreviewVariant: 'chat-order-cart'
          },
          quickAction: {
            label: 'Abrir Conversas no Chat',
            route: '/chat'
          }
        }
      },
      {
        id: 'imp-rag-sync-84pct-telemetry-fastpath-852',
        category: 'improvements',
        title: 'Sincronização RAG 50x mais Rápida na Fase Final (84%–100%) + Telemetria Detalhada Ao Vivo',
        description: 'Otimizado o carregamento de vetores existentes nas Camadas 8 a 10 (ignorando fragmentos legados inativos e reutilizando memória), reduzindo a etapa de 84% de minutos para milissegundos. O modal agora exibe cronômetro ao vivo, progresso por vetor gerado, checklist detalhado das Camadas 8–10 e botão de destravamento seguro.',
        tag: 'MELHORIA',
        badgeColor: 'bg-sky-500/20 text-sky-300 border-sky-500/30'
      }
    ]
  },
  {
    version: '8.5.1',
    date: '2026-11-27',
    summary: 'Agenda Financeira Cross-Dias: Pagamentos Em Espera, Quitação Automática em Dias Futuros e Pendência de Notas/Cupons Fiscais na Gaveta',
    notes: [
      {
        id: 'feat-cash-pending-agenda-cross-day-851',
        category: 'features',
        title: 'Agenda Financeira Cross-Dias (Clientes Em Espera + Notificações até Resolver)',
        description: 'Nova ferramenta para documentar vendas cujo pagamento falhou (ex.: cartão recusado na mesa) e acompanhar entre dias e fechamentos até o cliente pagar: cria alertas pulsantes no topo da tela e no Dashboard, notifica itens vencidos/para hoje, detecta automaticamente recebimentos compatíveis em extratos de dias futuros para quitação em 1 clique ("Quitar (XX/XX)"), gera link de cobrança WhatsApp e registra trilha de histórico por empresa.',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
        guide: {
          moduleGroup: 'system',
          moduleLabel: 'Conferência de Caixa • Agenda Cross-Dias (Pagamentos em Espera)',
          purpose: 'Garantir que nenhuma venda sem pagamento (como falha na maquininha ou cliente que ficou de pagar depois) seja esquecida quando o dia vira, notificando em todos os fechamentos até a quitação efetiva no caixa ou no banco.',
          whereToAccess: [
            '1. Menu Lateral Esquerdo ➔ Conferência Caixa (/conferencia-caixa)',
            '2. Na barra superior ou no Banner do Dashboard, clique em "Agenda" / "Abrir Agenda & Notificações"',
            '3. Para agendar direto de uma venda sem recebimento, clique no botão "Em Espera" na tabela lado a lado, na aba "Faltam" ou em "Deixar Em Espera (Agenda)" nos detalhes do pedido',
            '4. Quando o pagamento entrar em outro dia como sobra no banco, clique no botão pulsante "Quitar (XX/XX)" na coluna de sobras ou abra a Agenda para marcar como pago'
          ],
          howToTest: [
            '1. Abra um fechamento com uma venda pendente na coluna da esquerda (ex.: MESA 002 • DEBITO R$ 72,00) e clique em "Em Espera".',
            '2. Escolha o vencimento (ex.: Amanhã ou +3d), salve e observe o Banner pulsante da Agenda Financeira no topo da Conferência de Caixa e no Dashboard.',
            '3. Abra o modal da Agenda, confira os filtros ("Em Espera", "Vencidas / Hoje", "Resolvidas") e finalize clicando em "Pagamento Realizado".'
          ],
          uiSnapshot: {
            screenTitle: 'Tela: Conferência de Caixa (/conferencia-caixa) ➔ Cabeçalho, Banner & Tabela Conciliação',
            contextElements: ['🔔 Banner Agenda Cross-Dias (Pulsante)', '⚠️ Falta PDV: Em Espera', '💚 Sobra Banco Futura: Quitar (XX/XX)', '📅 Botão Agenda no Topo'],
            targetButtonLabel: '👆 Clique Aqui: Em Espera / Botão Agenda',
            targetButtonPosition: 'Coluna de ações de Vendas sem Recebimento ou barra superior / banner da Conferência de Caixa',
            visualPreviewVariant: 'hub-account-limits'
          },
          quickAction: {
            label: 'Abrir Conferência de Caixa (Agenda)',
            route: '/conferencia-caixa'
          }
        }
      },
      {
        id: 'feat-cash-missing-receipt-drawer-agenda-851',
        category: 'features',
        title: 'Registro Posterior de Notas e Cupons Fiscais Faltantes na Gaveta ("Nota Depois")',
        description: 'Permite registrar pendências de nota ou cupom fiscal quando houver falta de dinheiro em gaveta por compra ainda sem comprovante: anexe fotos ou PDF do cupom posteriormente, controle o prazo na mesma Agenda Cross-Dias e lance automaticamente a justificativa correspondente na gaveta ao dar baixa.',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
        guide: {
          moduleGroup: 'system',
          moduleLabel: 'Conferência de Caixa • Gaveta & Notas/Cupons Pendentes',
          purpose: 'Evitar que faltas de dinheiro na gaveta referentes a compras sem nota/cupom no fechamento fiquem sem rastreio, permitindo documentar no momento da conferência e anexar a nota depois com abatimento automático.',
          whereToAccess: [
            '1. Menu Lateral Esquerdo ➔ Conferência Caixa (/conferencia-caixa)',
            '2. Na aba "Espelho RelConferencia", coluna esquerda "Fechamento Físico da Gaveta" ➔ bloco "Justificativas de Gaveta"',
            '3. Clique no botão "Nota Depois" para agendar o valor faltante como pendência de comprovante fiscal',
            '4. Quando o cupom fiscal chegar, anexe o arquivo na Agenda e confirme para lançar a justificativa na gaveta'
          ],
          howToTest: [
            '1. Em um caixa com falta esperada em dinheiro (ex.: R$ 50,81), clique em "Nota Depois" no card de Justificativas de Gaveta.',
            '2. Informe a descrição da compra/fornecedor e salve na Agenda.',
            '3. Reabra a pendência pelo badge da gaveta ou Banner, anexe uma imagem de teste e clique em registrar o comprovante.'
          ],
          uiSnapshot: {
            screenTitle: 'Tela: Espelho RelConferencia ➔ Fechamento Físico da Gaveta',
            contextElements: ['💵 Esperado Pós-Sangria', '🧾 Justificativas de Gaveta', '➕ + Justificar', '📎 Anexo Foto/PDF'],
            targetButtonLabel: '👆 Clique Aqui: Nota Depois',
            targetButtonPosition: 'Cartão Justificativas de Gaveta na coluna esquerda da aba Espelho',
            visualPreviewVariant: 'hub-quick-replies'
          },
          quickAction: {
            label: 'Abrir Conferência de Caixa',
            route: '/conferencia-caixa'
          }
        }
      },
      {
        id: 'fix-cash-health-roadmap-operation-detail-props-851',
        category: 'fixes',
        title: 'Correção na Abertura do Modal de Detalhes via Roteiro de Saúde',
        description: 'Corrigido o repasse de propriedades para o modal de detalhes de operação dentro do modal "Saúde do Caixa", garantindo exibição completa do pedido, troca de forma de pagamento e acesso ao botão "Deixar Em Espera (Agenda)".',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-rose-500/20 text-rose-300 border-rose-500/30'
      }
    ]
  },
  {
    version: '8.5.0',
    date: '2026-11-27',
    summary: 'Conferência de Caixa Turbinada: Botão Saúde do Caixa Clicável (Roteiro p/ 100% + Batimento Rápido + Caixas Forçados Pulsantes), Reclassificação Dinheiro → Pendente, Máscara BRL Automática e Comparativo de Economia entre Maquininhas',
    notes: [
      {
        id: 'feat-cash-health-roadmap-and-forced-100-850',
        category: 'features',
        title: 'Card "Saúde do Caixa" Clicável (Roteiro até 100% + Batimento Rápido + Aviso Pulsante p/ Forçados)',
        description: 'Clicar em Saúde do Caixa abre agora o assistente completo para zerar pendências: decompõe a pontuação perdida, traz a nova mesa "Batimento Rápido" focada na Sobra/Falta (com pares candidatos, vinculação Δ em 1 clique e mesa lado a lado embutida) e permite marcar fechamentos auditados como "Forçado a 100%" com cor e aviso pulsante âmbar em toda a tela, histórico, dashboard, WhatsApp e PDF — sem apagar o valor real da sobra ou falta.',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
        guide: {
          moduleGroup: 'system',
          moduleLabel: 'Conferência de Caixa • Saúde 100% & Batimento Rápido',
          purpose: 'Mostrar exatamente tudo o que falta resolver para atingir 100% na Conferência de Caixa, acelerar o batimento entre vendas PDV e sobras bancárias pela diferença real (sobra/falta) e sinalizar de forma inconfundível com aviso pulsante qualquer caixa homologado manualmente como 100% Forçado.',
          whereToAccess: [
            '1. Menu Lateral Esquerdo ➔ Conferência Caixa (/conferencia-caixa)',
            '2. Carregue os arquivos do dia ou abra um fechamento no workspace',
            '3. No painel superior direito do resumo, clique diretamente no card "Saúde do Caixa (%)"',
            '4. Navegue pelas abas "Roteiro para 100%", "Batimento Rápido" ou use o bloco inferior "Forçar Caixa a 100%" informando o motivo'
          ],
          howToTest: [
            '1. Abra um fechamento com itens pendentes (ex.: 25/11 com Saúde 73% e Sobra +R$ 9,03) e clique no card "Saúde do Caixa".',
            '2. Na aba "Batimento Rápido", teste confirmar um par candidato ou selecionar itens PDV × Banco vendo o score subir em tempo real.',
            '3. No bloco inferior do Roteiro, escolha um motivo e clique em "Forçar Caixa a 100%" para ver o selo pulsante "FORÇADO A 100%" preservando "+R$ 9,03" no topo, histórico e PDF.'
          ],
          uiSnapshot: {
            screenTitle: 'Tela: Conferência de Caixa (/conferencia-caixa) ➔ Painel Superior de Saúde',
            contextElements: ['📊 Total Sistema (PDV)', '✅ Total Real Apurado', '⚖️ Diferença Geral', '⚡ 100% Forçado (Pulsante)'],
            targetButtonLabel: '👆 Clique Aqui: Card Saúde do Caixa (% / Resolver ➔ 100%)',
            targetButtonPosition: 'Canto superior direito do card principal de Veredito na Conferência de Caixa',
            visualPreviewVariant: 'hub-account-limits'
          },
          quickAction: {
            label: 'Abrir Conferência de Caixa',
            route: '/conferencia-caixa'
          }
        }
      },
      {
        id: 'feat-cash-delivery-reclassify-high-sim-notes-850',
        category: 'features',
        title: 'Reclassificação Dinheiro → Pendente, Sugestões Alta Semelhança e Anotações na Gaveta',
        description: 'Detecta automaticamente pedidos Delivery em Dinheiro compatíveis com falta física na gaveta (sugerindo mudança rápida para Nota Pendente com 1 clique), introduz sugestões digitais de alta semelhança (≥ 80% até R$ 25,00, ex.: Delivery com taxa à parte ou PIX aproximado) e libera anotações diretas em cada linha de Saídas Pagamentos no detalhamento da gaveta.',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
        guide: {
          moduleGroup: 'system',
          moduleLabel: 'Conferência de Caixa • Reclassificação PDV & Gaveta Auditável',
          purpose: 'Corrigir rapidamente erros comuns de caixa — como Delivery baixado em Dinheiro quando deveria ser Nota Pendente ou pedido com taxa de entrega paga à parte — e permitir justificar despesas da gaveta (ex.: Ref. 64,74 -> coxasobrecoxa) sem depender de planilhas externas.',
          whereToAccess: [
            '1. Menu Lateral Esquerdo ➔ Conferência Caixa (/conferencia-caixa)',
            '2. Abra a aba "Sugestões", "Pedidos PDV" ou clique em qualquer valor de operação PDV para abrir os detalhes e clicar em "Mudar p/ Pendente / PIX / Cartão"',
            '3. Na coluna esquerda "Fechamento Físico da Gaveta", clique em "Saídas Pagamentos (Vales/Contas)" e use o botão "Anotar" em qualquer item'
          ],
          howToTest: [
            '1. Clique em qualquer valor de pedido do PDV para visualizar seus itens e alternar a forma de pagamento (Dinheiro ↔ Pendente).',
            '2. Clique em "Saídas Pagamentos" na gaveta e salve uma observação de teste em uma baixa do TXT.'
          ],
          uiSnapshot: {
            screenTitle: 'Tela: Conferência de Caixa ➔ Espelho, Sugestões & Saídas da Gaveta',
            contextElements: ['💵 Dinheiro Contado R$ 0,00 (Só Sangria)', '🍔 Pedidos PDV (Filtros)', '🔄 Mudar p/ Pendente', '📝 Anotar Saída TXT'],
            targetButtonLabel: '👆 Clique Aqui: Mudar p/ Pendente ou Anotar Saída',
            targetButtonPosition: 'Cards de Sugestões / Detalhe do Pedido / Modal de Saídas da Gaveta',
            visualPreviewVariant: 'hub-quick-replies'
          },
          quickAction: {
            label: 'Abrir Conferência de Caixa',
            route: '/conferencia-caixa'
          }
        }
      },
      {
        id: 'imp-cash-acquirer-savings-mask-and-filters-850',
        category: 'improvements',
        title: 'Comparativo de Economia entre Maquininhas (Rede × C6), Máscara BRL Automática, Aba Pedidos PDV e Raio-X Auditável',
        description: 'Todos os campos monetários do sistema passaram a formatar centavos automaticamente ao digitar (estilo ATM, sem ponto/vírgula). Na Conferência de Caixa: preenchimento padrão "Só Sangria (R$ 0,00)" e "Pendentes Real = Sistema", aba exclusiva "Pedidos PDV" com filtros por origem (Delivery, Mesa, Balcão, Totem, Pendente), comparativo real de taxas MDR e economia mensal potencial entre adquirentes, detalhamento expandido de Cancelados / Descontos / Consumo Interno / Taxas Delivery + Casa e gráfico histórico restrito ao Dashboard.',
        tag: 'MELHORIA',
        badgeColor: 'bg-sky-500/20 text-sky-300 border-sky-500/30'
      },
      {
        id: 'fix-cash-false-drawer-zero-and-pending-reclass-warnings-850',
        category: 'fixes',
        title: 'Eliminação de Falsos Alertas na Gaveta com Sangria e em Pendentes Pós-Ajuste Manual',
        description: 'Corrigido o falso aviso "Saldo em dinheiro na gaveta zerado" quando a Sangria já cobria o fechamento TXT restando apenas diferença mínima, além de impedir o falso erro vermelho de "Divergência em Notas Pendentes" após o operador corrigir manualmente um pedido de Dinheiro para Pendente.',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-rose-500/20 text-rose-300 border-rose-500/30'
      }
    ]
  },
  {
    version: '8.4.9',
    date: '2026-11-27',
    summary: 'Switch ON/OFF Instantâneo nos Bots e no Flow Builder com Garantia de Parada/Ativação, Workspace SaaS Limpo com Máxima Área de Canvas e Exclusão em Cascata de Fluxos',
    notes: [
      {
        id: 'feat-bot-toggle-switch-and-clean-builder-workspace-849',
        category: 'features',
        title: 'Switch Interativo ON/OFF nos Cards de Bots & Workspace Limpo de Última Geração no Flow Builder',
        description: 'Novo interruptor ON/OFF direto nos cards de Fluxos Typebot, nos cards de Robôs com I.A. e na barra superior do Flow Builder. Ao desligar (OFF), o sistema desvincula a versão ativa e encerra todas as sessões em andamento (conversation_states) daquele fluxo para garantir que o bot pare de responder imediatamente; ao ligar (ON), publica a versão mais recente e garante a ativação na instância WhatsApp. Além disso, o Radar Ao Vivo passa a iniciar recolhido em uma barra slim de 1 linha, a biblioteca lateral de blocos do Builder agora é retrátil com filtro por categorias e o cabeçalho foi unificado em 1 linha para liberar máxima área útil de tela.',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
        guide: {
          moduleGroup: 'typebot-flow',
          moduleLabel: 'Robôs & Construtor Visual (Flow Builder) • Switch ON/OFF & Workspace Clean',
          purpose: 'Permitir ativar ou desativar qualquer robô/fluxo com 1 clique através de um Switch claro (garantindo silêncio imediato quando OFF e resposta imediata quando ON) e oferecer uma área de trabalho ampla, limpa e sem poluição visual para criar e editar fluxos.',
          whereToAccess: [
            '1. Menu Lateral Esquerdo ➔ Robôs (/settings/bots) ➔ Aba "Fluxos de Bot" ou "Robôs com I.A."',
            '2. No canto superior direito de cada card de Bot, clique no Switch "ON / OFF" para ligar ou desligar o robô instantaneamente',
            '3. Clique em "Editar no Builder" (/flows/:id/edit) para usar o novo workspace com barra única de 1 linha, Switch ON/OFF no topo, biblioteca lateral retrátil e Radar sob demanda'
          ],
          howToTest: [
            '1. Acesse /settings/bots e veja todos os seus cards de bots visíveis logo no topo da tela, sem painéis gigantes ocupando espaço.',
            '2. Clique no Switch "ON / OFF" de um fluxo para desligá-lo (OFF) ou ativá-lo (ON) e confira a confirmação imediata de status.',
            '3. Abra qualquer fluxo em "Editar no Builder" (/flows/:id/edit), filtre os blocos pelas abas (Todos | Msgs | Inputs | Lógica | Eventos) ou recolha a barra lateral para editar o canvas em tela cheia.'
          ],
          uiSnapshot: {
            screenTitle: 'Tela: Fluxos de Bot (/settings/bots) & Flow Builder (/flows/:id/edit)',
            contextElements: ['🟢 Respondendo no WhatsApp', '🔘 Switch ON / OFF', '📡 Radar & Testes (Slim)', '📐 Canvas Ampliado'],
            targetButtonLabel: '👆 Clique Aqui: Switch ON / OFF (Ativar ou Desativar Bot)',
            targetButtonPosition: 'Canto superior direito de cada Card de Bot e barra superior esquerda do Flow Builder',
            visualPreviewVariant: 'typebot-poll'
          },
          quickAction: {
            label: 'Abrir Central de Bots',
            route: '/settings/bots?tab=typebot'
          }
        }
      },
      {
        id: 'fix-delete-flow-cascade-conversation-states-849',
        category: 'fixes',
        title: 'Correção de Exclusão de Fluxos com Limpeza em Cascata de Sessões (conversation_states)',
        description: 'Corrigida a violação de chave estrangeira (conversation_states_flow_version_id_fkey) ao excluir um fluxo que já possuía histórico de sessões, adicionando ON DELETE CASCADE e política RLS no banco além de fallback de desvínculo no frontend.',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-rose-500/20 text-rose-300 border-rose-500/30'
      }
    ]
  },
  {
    version: '8.4.8',
    date: '2026-11-27',
    summary: 'Conferência de Caixa: Normalização Silenciosa Multi-Dias, Leitura C6 Pay Resumido, Rotina Bancária Salva com Alertas Operacionais e Correção de Ocultar Detalhes',
    notes: [
      {
        id: 'feat-cash-company-routine-bank-alerts-848',
        category: 'features',
        title: 'Rotina Salva de Bancos/Maquininhas por Empresa + Alertas de Relatório Ausente ou Zerado na Data',
        description: 'Agora a Conferência de Caixa permite cadastrar e fixar diretamente os bancos OFX e adquirentes esperados na rotina de cada empresa (ex.: Banco C6 OFX + C6 Pay + Rede), limpa entradas antigas mal classificadas e emite alertas específicos de auditoria quando faltar um relatório habitual no fechamento ou quando o arquivo vier sem valores válidos na data (R$ 0,00).',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
        guide: {
          moduleGroup: 'system',
          moduleLabel: 'Conferência de Caixa • Rotina Bancária & Auditoria de Arquivos',
          purpose: 'Mapear erros operacionais de fechamento alertando imediatamente quando faltar o envio de um extrato bancário/maquininha habitual da empresa (como um dos arquivos do C6 ou da Rede) ou quando o arquivo anexado não possuir valores válidos para a data do caixa.',
          whereToAccess: [
            '1. Menu Lateral Esquerdo ➔ Conferência Caixa (/conferencia-caixa)',
            '2. Na Visão Executiva (ou dentro do Checklist em "Gerenciar Arquivos & Checklist"), clique em "Gerenciar rotina"',
            '3. Selecione o banco OFX esperado (ex.: Banco C6 336) e clique em "Salvar Banco na Rotina", além de manter ativas as maquininhas habituais (C6 Pay / Rede)'
          ],
          howToTest: [
            '1. Em /conferencia-caixa, abra "Gerenciar rotina" e verifique se os bancos e maquininhas esperados da empresa estão salvos e ativos.',
            '2. Inicie uma conferência omitindo propositalmente um dos relatórios salvos (ou enviando um arquivo de outro dia / sem movimento aprovado na data).',
            '3. Confirme os alertas claros no painel de auditoria apontando exatamente qual relatório faltou ou veio zerado na data, e clique em "Ocultar Detalhes" para recolher o painel livremente.'
          ],
          uiSnapshot: {
            screenTitle: 'Tela: Conferência de Caixa (/conferencia-caixa) ➔ Rotina & Alertas de Auditoria',
            contextElements: ['🏦 Banco C6 (OFX)', '💳 Maquininha C6 Pay', '💳 Maquininha Rede', '⚠️ Relatório ausente / zerado'],
            targetButtonLabel: '👆 Clique Aqui: Salvar Banco na Rotina / Rotina & Checklist',
            targetButtonPosition: 'Painel "Gerenciar rotina" na Visão Executiva ou Checklist de Arquivos na Conferência',
            visualPreviewVariant: 'hub-account-limits'
          },
          quickAction: {
            label: 'Abrir Conferência de Caixa',
            route: '/conferencia-caixa'
          }
        }
      },
      {
        id: 'imp-cash-silent-multiday-and-c6pay-resumido-848',
        category: 'improvements',
        title: 'Normalização Silenciosa Multi-Dias, Otimização de Leitura e Suporte ao C6 Pay Resumido',
        description: 'Planilhas e extratos com vários dias de movimento agora são normalizados silenciosamente apenas para a competência do dia do caixa sem gerar avisos desnecessários; leitura otimizada para menor uso de memória/banco; e planilhas Relatorio-Vendas-C6Pay_Resumido sem colunas HORA/STATUS passaram a ser reconhecidas e alertadas sem descartar vendas válidas por corte de madrugada.',
        tag: 'MELHORIA',
        badgeColor: 'bg-sky-500/20 text-sky-300 border-sky-500/30'
      },
      {
        id: 'fix-cash-hide-audit-details-and-cutoff-848',
        category: 'fixes',
        title: 'Correção do Botão "Ocultar Detalhes" e Preservação de Lançamentos Sem Hora (00:00:00)',
        description: 'Corrigido o bug que impedia recolher os Alertas de Auditoria ao clicar em "Ocultar Detalhes" quando havia alertas críticos ativos, e corrigido o descarte indevido de transações OFX / C6 Pay sem granularidade de horário (00:00:00) no dia do caixa.',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-rose-500/20 text-rose-300 border-rose-500/30'
      }
    ]
  },
  {
    version: '8.4.7',
    date: '2026-11-27',
    summary: 'Hotfix Crítico de Produção: Eliminação do Loop Infinito de Requisições no Radar Ao Vivo de Fluxos (Typebot) com Trava de Concorrência e Debounce Realtime',
    notes: [
      {
        id: 'fix-live-flow-diagnostic-infinite-loop-847',
        category: 'fixes',
        title: 'Correção do Loop Infinito de Telemetria em Fluxos de Bot (ERR_INSUFFICIENT_RESOURCES)',
        description: 'Eliminado o ciclo reativo infinito entre resolveNodeAndBlockInfo, fetchDiagnosticData e useEffect no componente LiveFlowDiagnosticPanel que disparava milhares de requisições simultâneas ao Supabase ao abrir a tela de Fluxos de Bot (/settings/bots).',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-rose-500/20 text-rose-300 border-rose-500/30'
      },
      {
        id: 'imp-live-flow-diagnostic-concurrency-debounce-847',
        category: 'improvements',
        title: 'Mutex de Concorrência (isFetchingRef), Debounce Realtime e Pausa em Aba Oculta',
        description: 'Adicionada trava de requisição única em andamento (in-flight guard), debounce de 650ms para eventos Realtime de mensagens/estados, deduplicação por assinatura JSON de telemetria e suspensão automática do polling quando a aba está oculta.',
        tag: 'MELHORIA',
        badgeColor: 'bg-sky-500/20 text-sky-300 border-sky-500/30'
      }
    ]
  },
  {
    version: '8.4.6',
    date: '2026-11-27',
    summary: 'Radar Ao Vivo de Fluxos Typebot, HUD Boot On-Line & Ativo, Diagnóstico Técnico de Mensagens Bloqueadas com Desbloqueio em 1 Clique e Testador E2E WhatsApp FoodNext',
    notes: [
      {
        id: 'feat-live-flow-diagnostic-radar-hud-846',
        category: 'features',
        title: 'Radar Ao Vivo de Mensagens no Fluxo, HUD "Boot On-Line & Ativo" e Testador E2E FoodNext',
        description: 'Nova central de telemetria em tempo real (LiveFlowDiagnosticPanel) integrada à Lista de Fluxos Typebot e ao Construtor Visual (/flows/:id/edit). Exibe nitidamente quais instâncias WhatsApp estão conectadas e a hierarquia de prioridade dos fluxos ativos (1º Gatilhos Específicos > 2º Curinga ALL), rastreia cada mensagem que chega no WhatsApp indicando se entrou no fluxo, por quais blocos passou e em qual bloco está aguardando resposta (🔴 AO VIVO AQUI), diagnostica tecnicamente mensagens bloqueadas (ai_paused, status open, bot_status paused, gatilho não compatível) com botão de desbloqueio em 1 clique e inclui Testador E2E WhatsApp Real disparando da caixa FoodNext.',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
        guide: {
          moduleGroup: 'typebot-flow',
          moduleLabel: 'Fluxos de Bot (Typebot) • Radar Ao Vivo & Testador FoodNext',
          purpose: 'Mostrar com clareza qual Boot está On-Line e Ativo no WhatsApp, rastrear visualmente no canvas onde cada mensagem do cliente está entrando, passando ou parando no fluxo, diagnosticar a nível técnico por que uma mensagem recebida não entrou no fluxo (com correção em 1 clique) e disparar testes reais E2E usando a caixa FoodNext.',
          whereToAccess: [
            '1. Na Lista de Fluxos: Menu Lateral ➔ Robôs / Fluxos de Bot (/settings/bots?tab=typebot) ➔ Painel "BOOT ON-LINE & ATIVO" e abas do Radar de Mensagens / Testador E2E FoodNext',
            '2. No Construtor do Fluxo: Abra qualquer fluxo (/flows/:id/edit) ➔ Barra Superior ➔ Botão pulsante "📡 Radar & Teste FoodNext" (e badges ao vivo nos blocos do canvas)'
          ],
          howToTest: [
            '1. Acesse /settings/bots?tab=typebot ou abra um fluxo no Builder (/flows/:id/edit) e clique em "📡 Radar & Teste FoodNext".',
            '2. Na aba "Radar de Mensagens & Bloqueios", envie uma mensagem para o WhatsApp da loja (ou veja as últimas recebidas): se estiver bloqueada por pausa humana (ai_paused / status open), clique em "Desbloquear e Ativar Fluxo (1-Clique)".',
            '3. Na aba "Testador E2E (Via Caixa FoodNext)", clique em "⚡ Disparar Teste Real FoodNext" (ex.: "oi") e acompanhe os 4 passos até a resposta automática do fluxo e o destaque "🔴 AO VIVO AQUI" no bloco do canvas.'
          ],
          uiSnapshot: {
            screenTitle: 'Tela: Fluxos de Bot (/settings/bots?tab=typebot) & Builder (/flows/:id/edit)',
            contextElements: ['🟢 BOOT ON-LINE & ATIVO', '📡 Radar de Mensagens', '🔴 AO VIVO AQUI', '🧪 Testador E2E FoodNext'],
            targetButtonLabel: '📡 Radar & Teste FoodNext / Desbloquear (1-Clique)',
            targetButtonPosition: 'Topo da tela de Fluxos Typebot e barra superior do Construtor de Fluxos (/flows/:id/edit)',
            visualPreviewVariant: 'typebot-poll'
          },
          quickAction: {
            label: 'Abrir Fluxos & Radar Ao Vivo',
            route: '/settings/bots?tab=typebot'
          }
        }
      },
      {
        id: 'fix-resume-ai-typebot-flows-without-bots-846',
        category: 'fixes',
        title: 'Correção de Retomada de Automação (/resume-ai) para Empresas com Fluxos Typebot sem Bot Gemini',
        description: 'Corrigida a rota POST /api/v1/messages/resume-ai no backend (Server v8.3.0) que abortava antes de limpar o bloqueio de pausa humana (clearHumanPauseOverride) e de resetar ai_paused = false quando a empresa utilizava exclusivamente Fluxos Typebot (flows) sem registro na tabela bots. Adicionada também telemetria detalhada de diagnóstico em conversation_states e endpoint /api/v1/flows/diagnostic-summary.',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-amber-500/20 text-amber-300 border-amber-500/30'
      },
      {
        id: 'imp-flow-canvas-live-badges-and-orphan-alert-846',
        category: 'improvements',
        title: 'Badges Ao Vivo nos Blocos do Canvas e Alerta Visual de Opções sem Saída Conectada',
        description: 'Os nós do Construtor Visual (GroupNode e CustomNode) agora destacam em tempo real com anel verde/rosa pulsante os blocos por onde mensagens reais do WhatsApp passaram ou onde estão paradas aguardando resposta do cliente, além de alertar visualmente quando botões/menus de opções não possuem conexão de saída.',
        tag: 'MELHORIA',
        badgeColor: 'bg-cyan-500/20 text-cyan-300 border-cyan-500/30'
      }
    ]
  },
  {
    version: '8.4.5',
    date: '2026-11-26',
    summary: 'Blindagem de Integridade Financeira na Conferência de Caixa (Quarentena de Relatórios de Outra Data, Auditoria Cruzada de Pendentes e Isolamento de Fiado)',
    notes: [
      {
        id: 'feat-cash-cross-report-integrity-quarantine-845',
        category: 'features',
        title: 'Quarentena Automática de Relatórios de Outra Data e Auditoria Cruzada de Pendentes',
        description: 'O motor de Conferência de Caixa agora valida a data de todos os relatórios do PDV (final.txt, CAIXA_CEGO, RelConferencia, Itens Vendidos e Cancelamentos), isola automaticamente arquivos anexados de outro dia com alerta vermelho explicativo, faz fallback automático para o Caixa Cego do dia e exibe a soma comparativa (PDV × RelConferencia × Caixa Cego × Fechamento TXT) dentro do modal de Pendentes.',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
        guide: {
          moduleGroup: 'system',
          moduleLabel: 'Conferência de Caixa • Espelho & Auditoria de Pendentes',
          purpose: 'Impedir que um arquivo final.txt ou relatório do PDV anexado de outra data contamine os devedores pendentes, a sangria ou o saldo em dinheiro do caixa atual, exibindo a soma auditada em tempo real entre todos os relatórios do turno.',
          whereToAccess: [
            '1. Menu Lateral Esquerdo ➔ Conferência Caixa (/conferencia-caixa)',
            '2. Abra um fechamento ou carregue os relatórios do turno',
            '3. Na aba "Espelho RelConferencia", clique na linha "Pendentes" ou no botão "Detalhar composição" em "Saldo em Dinheiro"'
          ],
          howToTest: [
            '1. Abra o fechamento de 25/11/2026 em /conferencia-caixa.',
            '2. Verifique o alerta vermelho no topo indicando que o final.txt de 24/11/2026 (R$ 423,28) foi bloqueado automaticamente e o Saldo em Dinheiro Real passou a usar R$ 330,10 do Caixa Cego de 25/11.',
            '3. Clique na linha "Pendentes" (R$ 336,38) e confira a barra "Auditoria Cruzada de Pendentes" com a soma das 11 vendas do PDV.'
          ],
          uiSnapshot: {
            screenTitle: 'Conciliação Detalhada — Pendentes • Auditoria Cruzada',
            contextElements: ['Planilha PDV: R$ 336,38', 'RelConferencia: R$ 336,38', 'Caixa Cego: R$ 336,38'],
            targetButtonLabel: '👆 Clique Aqui: Linha Pendentes / Detalhar composição',
            targetButtonPosition: 'Aba Espelho RelConferencia ➔ Linha Pendentes ou Saldo em Dinheiro',
            visualPreviewVariant: 'hub-account-limits'
          },
          quickAction: {
            label: 'Abrir Conferência de Caixa',
            route: '/conferencia-caixa'
          }
        }
      },
      {
        id: 'fix-cash-pendente-fiado-exclusion-845',
        category: 'fixes',
        title: 'Isolamento de Notas Pendentes (Fiado) das Sugestões e Vínculos de Cartão/PIX',
        description: 'Vendas registradas no PDV como Nota Pendente (fiado para pagamento futuro) não entram mais em sugestões automáticas N:1 ou trocas de forma de pagamento (swapped_method) nem na lista de vínculos manuais de sobras bancárias.',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-amber-500/20 text-amber-300 border-amber-500/30'
      },
      {
        id: 'imp-cash-drawer-sangria-intermediaria-modal-845',
        category: 'improvements',
        title: 'Separação de Sangria Intermediária × Sangria CX. RET e Nomes nos Pendentes',
        description: 'Isolada a sangria intermediária do turno (já deduzida em Saídas Pagamentos do RelConferencia) para evitar subtração dupla na gaveta, adicionado modal clicável de detalhamento de Vales/Sangrias/Dinheiro, destaque da data do caixa no topo e vínculo automático do nome do cliente devedor nas vendas pendentes.',
        tag: 'MELHORIA',
        badgeColor: 'bg-cyan-500/20 text-cyan-300 border-cyan-500/30'
      }
    ]
  },
  {
    version: '8.4.4',
    date: '2026-11-25',
    summary: 'Correção de PIX Automático (CPF/CNPJ do Pagador), Observações de Preparo GastroFood e Paginação Completa no Simulador do Cardápio',
    notes: [
      {
        id: 'fix-gastrofood-pix-payer-identification-844',
        category: 'fixes',
        title: 'Correção do PIX Automático GastroFood (payer.identification / CPF do Pagador)',
        description: 'Corrigida a integração Iniciar_transacao_pix no servidor para montar APaymentData.payer com validação de CPF/CNPJ, reaproveitamento automático do documento cadastrado, persistência em contacts e orientação clara à IA para solicitar o CPF quando ausente, eliminando falhas HTTP 500 ao gerar QR Code/Copia e Cola PIX.',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-amber-500/20 text-amber-300 border-amber-500/30'
      },
      {
        id: 'fix-gastrofood-doc-modal-pagination-844',
        category: 'fixes',
        title: 'Paginação Completa e Itens com Preço nos Passos no Simulador do Cardápio',
        description: 'O modal de Documentação & Teste IA GastroFood agora pagina todas as opções do cardápio sem truncar no limite de 1.000 linhas do PostgREST, normaliza acentos na busca local e mantém produtos ativos cujo preço reside nos passos (ex: Refrigerante 600 ml, Refrigerante 2 L e Água 500 ml).',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-amber-500/20 text-amber-300 border-amber-500/30'
      },
      {
        id: 'imp-ai-item-complement-prep-notes-844',
        category: 'improvements',
        title: 'Atendimento IA: Aceite Natural de Observações de Preparo no Campo complement',
        description: 'Refinada a diretriz da Etapa 1 no motor de atendimento para confirmar naturalmente ajustes de preparo e retirada de ingredientes (ex: "sem tomate", "com bastante queijo") diretamente no campo complement do pedido GastroFood.',
        tag: 'MELHORIA',
        badgeColor: 'bg-cyan-500/20 text-cyan-300 border-cyan-500/30'
      }
    ]
  },
  {
    version: '8.4.3',
    date: '2026-11-25',
    summary: 'Raio-X Clicável da Gaveta e Sangria Intermediária na Conferência de Caixa + Responsividade das Telas de Login + Aviso de Impressão nos Pedidos IA',
    notes: [
      {
        id: 'feat-cash-drawer-outflows-xray-843',
        category: 'features',
        title: 'Conferência de Caixa: Raio-X Clicável de Saídas da Gaveta, Sangria Intermediária e Data Permanente',
        description: 'Adicionado modal detalhado (CashDrawerOutflowsModal) para inspecionar individualmente Saídas Pagamentos (Vales/Contas), Outras Saídas e Sangrias do Turno vs Fechamento (CX. RET) sem duplicar deduções no Saldo Sistema, além do badge permanente com a data do caixa selecionado em todas as abas.',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
        guide: {
          moduleGroup: 'system',
          moduleLabel: 'Conferência Caixa • Gaveta & Auditoria de Saídas',
          purpose: 'Dar transparência linha a linha sobre sangrias intermediárias de turno, vales/pagamentos na gaveta e saídas extras que afetam a diferença em dinheiro.',
          whereToAccess: [
            '1. Menu Lateral Esquerdo ➔ Conferência Caixa (/conferencia-caixa)',
            '2. Abra uma conferência e clique nas linhas clicáveis "(-) Saídas Pagamentos", "(-) Sangria Intermediária" ou "(-) Outras Saídas" dentro do painel da Gaveta'
          ],
          howToTest: [
            '1. Acesse Conferência Caixa (/conferencia-caixa) com uma conferência que tenha movimentação em dinheiro ou sangrias.',
            '2. Clique sobre "(-) Saídas Pagamentos" ou "(-) Sangria do Turno" para abrir o modal Raio-X e navegue entre as abas Pagamentos, Sangria e Dinheiro.'
          ],
          uiSnapshot: {
            screenTitle: 'Tela: Conferência Caixa (/conferencia-caixa) ➔ Gaveta de Dinheiro',
            contextElements: ['📅 Caixa: DD/MM/AAAA', '💵 Esperado na Gaveta', '🧾 Sangria do Turno', '↩️ Desfazer Último'],
            targetButtonLabel: '(-) Saídas Pagamentos / Sangria do Turno',
            targetButtonPosition: 'Card resumido da Gaveta dentro da Conferência de Caixa (linhas sublinhadas com seta)',
            visualPreviewVariant: 'chat-history-sync'
          },
          quickAction: {
            label: 'Abrir Conferência Caixa',
            route: '/conferencia-caixa'
          }
        }
      },
      {
        id: 'imp-cash-diff-audit-and-printer-copy-843',
        category: 'improvements',
        title: 'Detalhamento de Diferença Geral, Motor de Extração PDV e Painel de Impressora GastroFood',
        description: 'Refinamentos no motor de conciliação e itens operacionais para separar corretamente sangria intermediária, itens manuais e pendências do PDV, além de atualizar o painel de Aviso de Impressão em Configurações informando o disparo automático do recado na conclusão de pedidos GastroFood pela IA.',
        tag: 'MELHORIA',
        badgeColor: 'bg-cyan-500/20 text-cyan-300 border-cyan-500/30'
      },
      {
        id: 'fix-login-responsive-scroll-843',
        category: 'fixes',
        title: 'Correção de Rolagem e Enquadramento Mobile nas Telas de Login (Cliente e Admin)',
        description: 'Aplicado container rolável compatível com #root fixo em ClientLogin e AdminLogin (loginLayoutClasses), impedindo cortes verticais em telas pequenas ou quando o teclado virtual do celular é aberto.',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-amber-500/20 text-amber-300 border-amber-500/30'
      }
    ]
  },
  {
    version: '8.4.2',
    date: '2026-11-24',
    summary: 'Blindagem Anti-Piscadas & Perda de Edição em Tempo Real (Mantendo Chat Ao Vivo) + Evoluções de Precisão na Conferência de Caixa (D+1, Fundo Noite, Breakdown por Origem e Alertas PDV)',
    notes: [
      {
        id: 'feat-cash-precision-d1-drawer-breakdowns-842',
        category: 'features',
        title: 'Conferência de Caixa 2.0: Recuperação D+1, Fundo Noite + Só Sangria e Detalhamento por Origem',
        description: 'Motor de conciliação financeira evoluído com recuperação automática D+1 para pagamentos liquidados no dia seguinte, subtotais detalhados por banco/adquirente nos cartões de PIX e Cartões (Banco C6, Itaú, Rede, C6 Pay), tolerância inteligente de micro-diferenças (até R$ 5,00 / 30 min), recalibração da Saúde do Caixa, ajuste manual de Base PDV / Fundo Noite e atalho "Só Sangria (R$ 0,00)" no fechamento da gaveta.',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
        guide: {
          moduleGroup: 'system',
          moduleLabel: 'Conferência Caixa • Motor D+1, Gaveta & Origens',
          purpose: 'Eliminar falsas faltas causadas por virada de turno (D+1) ou arredondamentos pequenos, espelhar fielmente o modelo de fechamento manual da planilha (Fundo Noite / Só Sangria) e mostrar rapidamente quanto entrou em cada banco ou adquirente.',
          whereToAccess: [
            '1. Menu Lateral Esquerdo ➔ Conferência Caixa (/conferencia-caixa)',
            '2. Abra uma conferência em rascunho ou clique em "+ Nova Conferência" e importe os arquivos',
            '3. Nos cards "PIX (OFX + Maquininhas)" e "Cartões (Rede + C6 Pay)", confira a linha inferior com os valores separados por banco/adquirente',
            '4. No card "Dinheiro em Gaveta", clique no campo contado/configuração para usar "Ajustes PDV Base / Fundo Noite" ou marcar "Só Sangria (R$ 0,00)"'
          ],
          howToTest: [
            '1. Acesse Conferência Caixa (/conferencia-caixa) e abra o rascunho ou importe extratos com movimento de turno noturno/D+1.',
            '2. Verifique nos cartões PIX e Cartões o detalhamento por origem (ex.: Banco C6, Rede, C6 Pay) abaixo das sobras/faltas.',
            '3. Abra o card Dinheiro em Gaveta, ajuste o Fundo de Caixa Noite ou clique em "Só Sangria (R$ 0,00)" e observe o recálculo imediato na Saúde do Caixa.'
          ],
          uiSnapshot: {
            screenTitle: 'Tela: Conferência Caixa (/conferencia-caixa) ➔ Cards & Dinheiro em Gaveta',
            contextElements: ['📊 Saúde do Caixa', '💠 PIX (por Origem)', '💳 Cartões (Rede / C6 Pay)', '💵 Dinheiro em Gaveta', '📝 Observações'],
            targetButtonLabel: 'Ajustes PDV Base / Só Sangria (R$ 0,00)',
            targetButtonPosition: 'Cartão "Dinheiro em Gaveta" e cabeçalho de métricas de PIX / Cartões',
            visualPreviewVariant: 'chat-history-sync'
          },
          quickAction: {
            label: 'Abrir Conferência Caixa',
            route: '/conferencia-caixa'
          }
        }
      },
      {
        id: 'feat-cash-operational-alerts-842',
        category: 'features',
        title: 'Alertas Operacionais Automáticos de Mesas Transferidas, Duplicidades e Comandas Zeradas',
        description: 'A análise operacional da Conferência de Caixa agora detecta automaticamente mesas transferidas/reabertas entre turnos, lançamentos potencialmente duplicados em janela curta e comandas fechadas com valor zerado, facilitando a auditoria rápida do fechamento.',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
        guide: {
          moduleGroup: 'system',
          moduleLabel: 'Conferência Caixa • Auditoria Operacional do PDV',
          purpose: 'Apontar automaticamente anomalias operacionais comuns do salão e delivery (mesas transferidas, possíveis duplicidades e comandas zeradas) sem precisar revisar centenas de linhas manualmente.',
          whereToAccess: [
            '1. Menu Lateral Esquerdo ➔ Conferência Caixa (/conferencia-caixa)',
            '2. Abra uma conferência com os arquivos do PDV importados',
            '3. Acesse a aba de auditoria/itens operacionais ou clique no banner de alertas no topo do fechamento'
          ],
          howToTest: [
            '1. Em Conferência Caixa, abra um fechamento com relatórios do PDV importados.',
            '2. Clique na barra/aba de alertas operacionais para visualizar mesas transferidas, comandas zeradas e eventuais duplicidades destacadas.'
          ],
          uiSnapshot: {
            screenTitle: 'Tela: Conferência Caixa ➔ Alertas de Auditoria Operacional',
            contextElements: ['⚠️ Alertas de Auditoria', '🍽️ Mesas Transferidas', '🔁 Duplicidades', '🧾 Comandas Zeradas'],
            targetButtonLabel: 'Ver Detalhes / Itens Operacionais',
            targetButtonPosition: 'Faixa superior de alertas e abas inferiores de detalhes na Conferência de Caixa',
            visualPreviewVariant: 'chat-history-sync'
          },
          quickAction: {
            label: 'Ver Alertas na Conferência',
            route: '/conferencia-caixa'
          }
        }
      },
      {
        id: 'fix-realtime-anti-flicker-edit-stability-842',
        category: 'fixes',
        title: 'Correção Definitiva de Piscadas e Perda de Digitação durante Edições (Mantendo Chat Ao Vivo)',
        description: 'Eliminados ciclos invisíveis de re-renderização e resets de formulários causados por heartbeats de instâncias WhatsApp, eventos de renovação de token (TOKEN_REFRESHED) / foco de aba e seletores globais do Zustand. Formulários da Conferência de Caixa, CRM Kanban (edição otimista com debounce), Contatos, Robôs, Agentes e Configurações agora preservam foco e texto digitado intactos, mantendo 100% em tempo real a atualização de mensagens e conversas no Chat.',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-amber-500/20 text-amber-300 border-amber-500/30',
        guide: {
          moduleGroup: 'system',
          moduleLabel: 'Estabilidade Realtime & Formulários • Blindagem Global',
          purpose: 'Impedir que a tela pisque, troque inputs ou zere o texto enquanto o usuário edita observações, cards do CRM, contatos ou configurações — sem perder nenhuma atualização instantânea de mensagens do WhatsApp.',
          whereToAccess: [
            '• Chat Ao Vivo (/chat): Atualização instantânea de mensagens e conversas preservada em tempo real',
            '• Conferência Caixa (/conferencia-caixa): Campo Observações com buffer estável e zero recargas por heartbeat',
            '• CRM Kanban (/crm), Contatos (/contacts) e Configurações (/settings): Edição fluida sem resets por eventos em segundo plano'
          ],
          howToTest: [
            '1. Abra Conferência Caixa (/conferencia-caixa) ou um card do CRM (/crm) e comece a digitar no campo de Observações / notas.',
            '2. Alterne de aba do navegador e volte após 20 segundos (simulando heartbeats e checagem de foco): o cursor e o texto digitado devem permanecer exatamente intactos, sem piscadas.',
            '3. Com /chat aberto em paralelo ou na sequência, envie/receba uma mensagem via WhatsApp e confirme que a conversa continua atualizando ao vivo.'
          ],
          uiSnapshot: {
            screenTitle: 'Sistema Global ➔ Edição Estável + Chat Tempo Real Ativo',
            contextElements: ['💬 Chat Realtime SUBSCRIBED', '📝 Edição Preservada', '🛡️ Anti-Heartbeat Churn', '⚡ Seletores useShallow'],
            targetButtonLabel: 'Digitação Protegida sem Reset',
            targetButtonPosition: 'Formulários, modais, CRM Kanban, Conferência Caixa e tela de Chat (/chat)',
            visualPreviewVariant: 'chat-history-sync'
          },
          quickAction: {
            label: 'Testar no Chat / Conferência',
            route: '/chat'
          }
        }
      },
      {
        id: 'imp-granular-store-selectors-singleflight-842',
        category: 'improvements',
        title: 'Seletores Granulares (useShallow) em 15 Telas & Deduplicação Single-Flight de Tenant',
        description: 'Refatoração de performance em 15 componentes e páginas para assinarem apenas os campos necessários da store (evitando re-renders em cascata quando chegam mensagens) e proteção single-flight com igualdade estrutural no carregamento de configurações da empresa.',
        tag: 'MELHORIA',
        badgeColor: 'bg-sky-500/20 text-sky-300 border-sky-500/30'
      }
    ]
  },
  {
    version: '8.4.1',
    date: '2026-11-23',
    summary: 'Construtor Visual Typebot 30/30 Completo: Submenu Técnico (Instruções + Exemplo Funcional) em Todos os Botões, Auditor Anti-Loop, Escopo por Caixa e Motor FlowEngine Blindado',
    notes: [
      {
        id: 'feat-flowbuilder-30-submenu-examples-841',
        category: 'features',
        title: 'Submenu Interativo nos 30 Blocos (1-) Instruções de Uso & 2-) Exemplo Funcional)',
        description: 'Todos os 30 botões da paleta lateral do Construtor de Fluxos (Bubbles, Inputs, Condicionais e Eventos) agora oferecem um submenu flutuante sem sobreposição com guia técnico completo (comportamento real WhatsApp, variáveis e anti-loop), geração instantânea de mini-fluxos de exemplo conectados no canvas e botão de teste imediato no simulador.',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
        guide: {
          moduleGroup: 'typebot-flow',
          moduleLabel: 'Fluxos de Bot (Typebot) • Paleta dos 30 Blocos & Submenu',
          purpose: 'Permitir que qualquer técnico entenda rapidamente como configurar cada um dos 30 blocos no WhatsApp real e gere um exemplo funcional conectado com 1 clique para testar sem risco.',
          whereToAccess: [
            '1. Menu Lateral ➔ Robôs / Fluxos de Bot (/settings/bots?tab=typebot) ➔ Abrir no Builder',
            '2. Na paleta esquerda de blocos (30 botões em Bubbles, Inputs, Condicionais e Eventos), clique em qualquer bloco',
            '3. Escolha "1-) Instruções de uso" (gaveta completa) ou "2-) Exemplo" / "Exemplo+Chat"'
          ],
          howToTest: [
            '1. Abra um fluxo no Construtor Visual e clique no bloco "Botão" ou "Webhook" na barra esquerda.',
            '2. Clique em "1-) Instruções de uso" para abrir o guia técnico com roteiro prático FoodNext ↔ Ronaldo.',
            '3. Clique em "Gerar Exemplo + Testar Agora" e confira o fluxo já montado rodando no Simulador com a gaveta "Vars".'
          ],
          uiSnapshot: {
            screenTitle: 'Tela: Construtor de Fluxo (/flows/:id/edit) ➔ Paleta Esquerda + Submenu',
            contextElements: ['💬 Texto', '🔘 Botão', '🔀 Condição', '🪝 Webhook', '🛡️ Anti-Loop ✓'],
            targetButtonLabel: '1-) Instruções de uso / 2-) Exemplo',
            targetButtonPosition: 'Ao clicar em qualquer um dos 30 blocos da barra lateral esquerda',
            visualPreviewVariant: 'typebot-poll'
          },
          quickAction: {
            label: 'Abrir Fluxos de Bot (Typebot)',
            route: '/settings/bots?tab=typebot'
          }
        }
      },
      {
        id: 'feat-flow-antiloop-scope-841',
        category: 'features',
        title: 'Auditor de Saúde Anti-Loop & Escopo Isolado por Caixa (Instância WhatsApp)',
        description: 'Novo botão "Anti-Loop ✓ / Saúde" no cabeçalho analisa ciclos sem pausa, subfluxos recursivos e gatilhos abertos antes de publicar em produção. Na aba Configurações, agora é possível restringir um fluxo a caixas específicas (ex.: apenas FoodNext para homologação).',
        tag: 'NOVIDADE',
        badgeColor: 'bg-indigo-500/20 text-indigo-300 border-indigo-500/30',
        guide: {
          moduleGroup: 'typebot-flow',
          moduleLabel: 'Fluxos de Bot • Segurança Anti-Loop & Escopo por Caixa',
          purpose: 'Impedir loops infinitos em atendimento real no WhatsApp e proteger linhas comerciais de produção permitindo homologar fluxos isolados somente em caixas de teste como a FoodNext.',
          whereToAccess: [
            '• Auditoria: Cabeçalho do Construtor de Fluxos ➔ Botão "Anti-Loop ✓ / Saúde"',
            '• Escopo por Caixa: Aba "Configurações" no topo do builder ➔ "Escopo de Caixas (Instâncias WhatsApp)"'
          ],
          howToTest: [
            '1. Clique em "Anti-Loop ✓" no topo do FlowBuilder para inspecionar alertas e pular direto para o bloco indicado.',
            '2. Acesse a aba "Configurações" e marque somente a caixa desejada (ex.: FoodNext) antes de publicar.'
          ],
          uiSnapshot: {
            screenTitle: 'Tela: Construtor de Fluxo ➔ Barra Superior & Configurações',
            contextElements: ['Importar', 'Exportar', '🛡️ Anti-Loop ✓', '▶ Testar', 'Publicar no Ar'],
            targetButtonLabel: '🛡️ Anti-Loop ✓ / Escopo de Caixas',
            targetButtonPosition: 'Topo direito do cabeçalho e aba Configurações do fluxo',
            visualPreviewVariant: 'typebot-poll'
          },
          quickAction: {
            label: 'Abrir Gerenciador de Fluxos',
            route: '/settings/bots?tab=typebot'
          }
        }
      },
      {
        id: 'imp-flow-inspector-simulator-841',
        category: 'improvements',
        title: 'Inspetor de Propriedades e Simulador Completo com Variáveis em Tempo Real',
        description: 'Adicionados editores dedicados para Script (com teste inline), Teste A/B, Reply citado, Comando CRM, URLs de Seleção de Imagem, validação/retentativas em inputs tipados e Webhook com JSON Path + botão "Testar API". O Simulador agora executa todos os 30 blocos e inclui inspetor ao vivo "Vars".',
        tag: 'MELHORIA',
        badgeColor: 'bg-sky-500/20 text-sky-300 border-sky-500/30'
      },
      {
        id: 'fix-flowengine-runtime-and-ui-841',
        category: 'fixes',
        title: 'Correção de Webhook GET, Condições Multi-Regra, text_input, file_input, Handoff e Cache Dev/WS',
        description: 'Corrigidos no motor backend (FlowEngine + EventProcessor) falha ao enviar body em Webhook GET, avaliação de condition.items[] e saída -else, handles -opt- em botões/enquetes, pausa em text_input, aceitação de anexos sem legenda em file_input, envio de aviso + pausa de IA no Handoff, guarda anti-loop síncrono e limpeza automática de cache SW/HMR em desenvolvimento e erro HTTP 400 na listagem de caixas.',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-amber-500/20 text-amber-300 border-amber-500/30'
      }
    ]
  },
  {
    version: '8.4.0',
    date: '2026-11-23',
    summary: 'Dashboard Executivo de Conferência de Caixa, Exclusão de Fechamentos, Envio WhatsApp (FoodNext), Relatório PDF A4 e Memória Adaptativa de Bancos (Itaú + C6)',
    notes: [
      {
        id: 'feat-cash-executive-dashboard-whatsapp-pdf-840',
        category: 'features',
        title: 'Novo Dashboard Executivo + Envio via WhatsApp (FoodNext) + Exportação PDF A4 & Exclusão de Caixas',
        description: 'Ao abrir Conferência Caixa (/conferencia-caixa), uma nova tela de Dashboard Executivo exibe KPIs históricos, gráficos multi-turnos por data/horário/operador e a lista de fechamentos salvos com ações diretas para Abrir, Enviar Resumo por WhatsApp via instância FoodNext (solicitando o número apenas na 1ª vez), Gerar Relatório Executivo em PDF A4 e Excluir lançamentos duplicados.',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
        guide: {
          moduleGroup: 'system',
          moduleLabel: 'Conferência Caixa • Dashboard Executivo, WhatsApp & PDF',
          purpose: 'Centralizar o gerenciamento de fechamentos de caixa em uma visão limpa e executiva, permitindo remover caixas duplicados, exportar PDF A4 pronto para diretoria e enviar o resumo por WhatsApp em 1 clique pela instância FoodNext sem redigitar o celular da empresa.',
          whereToAccess: [
            '1. Menu Lateral Esquerdo ➔ Conferência Caixa (/conferencia-caixa) — abre diretamente no novo Dashboard Executivo',
            '2. Nos cards de fechamento: clique em "Abrir", "WhatsApp", "PDF" ou no ícone de lixeira "Excluir" (ou em "+ Nova Conferência" no topo)',
            '3. Dentro de um caixa aberto, use "← Voltar ao Dashboard" para alternar sem perder seu rascunho ou use os botões "WhatsApp" e "PDF" na barra superior'
          ],
          howToTest: [
            '1. Acesse Conferência Caixa (/conferencia-caixa) e confira os KPIs consolidados, a barra de histórico por dia/horário e os cartões dos fechamentos.',
            '2. Em um fechamento salvo (ou duplicado), clique no botão "Excluir" e confirme no modal com data/horário/operador.',
            '3. Clique em "WhatsApp" em qualquer fechamento: na 1ª vez informe o celular da empresa e marque para manter salvo; nos próximos cliques o resumo será disparado direto pela API FoodNext.',
            '4. Clique em "PDF" para abrir a visualização executiva limpa em A4 pronta para salvar em PDF.'
          ],
          uiSnapshot: {
            screenTitle: 'Tela: Conferência Caixa (/conferencia-caixa) ➔ Dashboard Executivo',
            contextElements: ['📊 KPIs & Evolução', '➕ Nova Conferência', '📱 WhatsApp FoodNext', '🖨️ PDF A4', '🗑️ Excluir'],
            targetButtonLabel: '+ Nova Conferência / WhatsApp / PDF',
            targetButtonPosition: 'Painel inicial de /conferencia-caixa (cards de fechamentos) e barra superior do workspace',
            visualPreviewVariant: 'chat-history-sync'
          },
          quickAction: {
            label: 'Abrir Dashboard de Caixa',
            route: '/conferencia-caixa'
          }
        }
      },
      {
        id: 'feat-cash-adaptive-bank-routine-840',
        category: 'features',
        title: 'Memória Inteligente por Empresa dos Bancos Trabalhados (Itaú + C6) e Relatórios Diários',
        description: 'Identificação canônica de bancos brasileiros em extratos OFX e planilhas (ex.: Banco Itaú 341 e Banco C6 336). O sistema aprende continuamente com o uso quais bancos e relatórios fazem parte da rotina da empresa, exibindo alerta específico caso algum banco habitual (ex.: Itaú ausente quando só o C6 foi enviado) ou relatório diário esteja faltando, com opção de dispensar pontualmente ("Sem mov. hoje").',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
        guide: {
          moduleGroup: 'system',
          moduleLabel: 'Conferência Caixa • Rotina Bancária Aprendida',
          purpose: 'Garantir que nenhum extrato bancário (Itaú, C6 ou outro banco habitual da loja) ou relatório diário seja esquecido ao conciliar o caixa.',
          whereToAccess: [
            '1. Menu Lateral Esquerdo ➔ Conferência Caixa (/conferencia-caixa)',
            '2. No Dashboard, confira os bancos memorizados no 4º cartão ("Rotina Bancária Aprendida") ou dentro da conferência no banner "Checklist dos Relatórios"',
            '3. Caso algum banco não tenha tido movimento no dia, clique em "Sem mov. hoje" (ou "Reativar na rotina" quando desejar voltar a exigir)'
          ],
          howToTest: [
            '1. Envie e salve uma conferência contendo os extratos OFX do Banco Itaú e do Banco C6 + adquirentes + relatórios do PDV.',
            '2. Inicie "+ Nova Conferência" e envie apenas o OFX do C6: observe o checklist avisar automaticamente que faltou o extrato do Banco Itaú.'
          ],
          uiSnapshot: {
            screenTitle: 'Tela: Conferência Caixa ➔ Banner de Checklist & Rotina Aprendida',
            contextElements: ['🏦 Banco C6 ✅', '⚠️ Banco Itaú Faltando', '💳 Rede & C6 Pay'],
            targetButtonLabel: 'Ver Checklist / Rotina',
            targetButtonPosition: 'Banner de Completude abaixo do upload e Cartão 4 do Dashboard Executivo',
            visualPreviewVariant: 'chat-history-sync'
          },
          quickAction: {
            label: 'Conferir Checklist de Bancos',
            route: '/conferencia-caixa'
          }
        }
      },
      {
        id: 'imp-cash-multi-shift-and-rule-isolation-840',
        category: 'improvements',
        title: 'Distinção de Múltiplos Caixas no Mesmo Dia & Isolamento de Configurações Internas',
        description: 'Gráfico histórico, lista do Dashboard e seletor superior exibem horário HH:MM, operador e turno para diferenciar dois ou mais fechamentos na mesma data, mantendo registros internos de rotina e telefone WhatsApp protegidos fora da tabela editável da Fórmula 1.',
        tag: 'MELHORIA',
        badgeColor: 'bg-cyan-500/20 text-cyan-300 border-cyan-500/30'
      }
    ]
  },
  {
    version: '8.3.9',
    date: '2026-11-22',
    summary: 'Checklist Inteligente 7 DataDivas + 3 Banco, Drill-Down em 2 Níveis (Cartões/PIX ➔ Operações ➔ Itens), Correção C6 Pay com Senha e DevLogger em system_logs',
    notes: [
      {
        id: 'feat-cash-7-plus-3-and-drilldown-839',
        category: 'features',
        title: 'Checklist 7 DataDivas + 3 Banco & Drill-Down em 2 Níveis (Operações ➔ Itens da Comanda)',
        description: 'Nova verificação automática dos 10 relatórios recomendados (7 do PDV DataDivas: PlanilhaRecebimento, ProdutosVendidos, ProdutosCancelados, QuantidadeDescontos, RelConferencia, Fita Mov.Caixa .txt e Resumo Fechamento .txt + 3 Bancos/Maquininhas: OFX, Rede e C6 Pay), com banner visual de arquivos faltantes e navegação em 2 níveis: clique em PIX/Cartões para ver as operações e clique em qualquer operação para abrir todos os itens consumidos, combos, descontos, taxa removida, mesas reabertas, CMV de consumo interno e ranking por garçom/módulo.',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
        guide: {
          moduleGroup: 'system',
          moduleLabel: 'Conferência Caixa • Checklist 7+3 & Auditoria por Operação',
          purpose: 'Garantir conciliação completa avisando imediatamente quando faltar algum dos 7 relatórios do DataDivas ou 3 relatórios bancários/adquirentes, permitindo investigar cada diferença até o nível dos itens vendidos na mesa/comanda.',
          whereToAccess: [
            '1. Menu Lateral Esquerdo ➔ Conferência Caixa (/conferencia-caixa)',
            '2. Envie os relatórios do dia pelo botão "Carregar Arquivos" — o banner "Completude dos Relatórios (7 Sistema + 3 Banco)" indica o que já entrou e o que falta',
            '3. Clique nos cartões "PIX" ou "Cartões" (ou em qualquer linha do Espelho Financeiro) para detalhar as operações do período',
            '4. Clique em qualquer número de pedido/mesa com ícone de lupinha para abrir o modal de Itens da Operação, cancelamentos, descontos e alertas de taxa removida/reabertura'
          ],
          howToTest: [
            '1. Abra Conferência Caixa (/conferencia-caixa) e envie parte dos relatórios (ex.: apenas PlanilhaRecebimento + OFX): confira o alerta destacando exatamente os relatórios pendentes entre os 7 DataDivas e 3 Bancos.',
            '2. Envie ProdutosVendidos.xlsx, ProdutosCancelados.xlsx, QuantidadeDescontos.xlsx e o Resumo Fechamento.txt junto.',
            '3. Clique em "Cartões" ou "PIX" para listar as operações e clique em uma operação para visualizar os itens da comanda e os indicadores de Auditoria Avançada.'
          ],
          uiSnapshot: {
            screenTitle: 'Tela: Conferência Caixa (/conferencia-caixa) ➔ Completude 7+3 & Drill-Down',
            contextElements: ['📋 7 Sistema + 3 Banco', '💳 Cartões / PIX', '🔍 Detalhe Operações & Itens'],
            targetButtonLabel: '🔍 Ver Itens da Operação',
            targetButtonPosition: 'Banner de Completude abaixo do upload e cards/tabelas clicáveis no Espelho Financeiro e Cruzamento',
            visualPreviewVariant: 'chat-history-sync'
          },
          quickAction: {
            label: 'Abrir Conferência Caixa',
            route: '/conferencia-caixa'
          }
        }
      },
      {
        id: 'fix-cash-encrypted-c6-ref-and-modal-839',
        category: 'fixes',
        title: 'Correção de Leitura da Planilha C6 Pay com Senha (Cabeçalhos Fora do !ref) & Modal de Senha',
        description: 'Planilhas oficiais da C6 Pay criptografadas exportadas com dimensionamento deslocado (!ref="A6:AJ62" acima do cabeçalho A4:AJ4) agora têm o range expandido automaticamente em todas as abas após o desbloqueio, eliminando o erro "Formato de planilha não reconhecido automaticamente pela Fórmula 1." e destravando o modal corretamente após falhas.',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-amber-500/20 text-amber-300 border-amber-500/30'
      },
      {
        id: 'imp-cash-devlogger-system-logs-839',
        category: 'improvements',
        title: 'Telemetria Estruturada no Antigravity DevLogger, Console & Supabase system_logs',
        description: 'Falhas de importação/leitura, tentativas de senha incorreta, desbloqueios e erros ao salvar/fechar ou consultar a IA agora registram diagnósticos ricos (abas detectadas, amostras de cabeçalho, stack e código de erro sem expor senhas) diretamente no Antigravity DevLogger, no Console e com persistência JSONB válida em system_logs.',
        tag: 'MELHORIA',
        badgeColor: 'bg-cyan-500/20 text-cyan-300 border-cyan-500/30'
      }
    ]
  },
  {
    version: '8.3.8',
    date: '2026-11-22',
    summary: 'Correção Definitiva de Salvamento Multiempresa (RLS allowed_companies + HTTP 406) na Conferência de Caixa',
    notes: [
      {
        id: 'fix-cash-save-multitenant-rls-406-838',
        category: 'fixes',
        title: 'Correção de "Erro ao salvar: falha desconhecida" e HTTP 406 para Usuários Multiempresa',
        description: 'Atualizadas as políticas RLS no Supabase (DB_SETUP_CASH_RECONCILIATION.sql) para autorizar usuários com acesso via tenant_users.allowed_companies (ex.: Edilza em Burguer Plus), substituído .single() por .maybeSingle() nas gravações da Conferência Caixa para eliminar HTTP 406 e adicionada recuperação automática para sessões remotas removidas.',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-amber-500/20 text-amber-300 border-amber-500/30'
      },
      {
        id: 'imp-cash-error-diagnostics-and-fallback-838',
        category: 'improvements',
        title: 'Fallback Transparente em Leituras/Edições e Mensagens Reais de Erro PostgREST',
        description: 'Operações na Conferência Caixa agora detectam respostas vazias/filtradas silenciosamente por RLS multiempresa (PGRST116 / 406 / SELECT vazio), carregando histórico e regras da loja corretamente e exibindo mensagens descritivas caso ocorra alguma falha de rede.',
        tag: 'MELHORIA',
        badgeColor: 'bg-cyan-500/20 text-cyan-300 border-cyan-500/30'
      }
    ]
  },
  {
    version: '8.3.7',
    date: '2026-11-22',
    summary: 'Desbloqueio Automático de Planilhas Protegidas (C6 Pay / 6 Primeiros Dígitos do CNPJ) com Memória de Senha Fixa por Empresa',
    notes: [
      {
        id: 'feat-cash-fixed-password-memory-837',
        category: 'features',
        title: 'Memória de Senha Fixa na 1ª Vez para Planilhas Protegidas (Relatorio-Vendas-C6Pay_Detalhado)',
        description: 'Na primeira vez que uma planilha criptografada é enviada, um modal assistido solicita a senha (com dica padrão C6 Pay dos 6 primeiros dígitos do CNPJ e extração automática caso cole o CNPJ completo) e salva a senha fixa por empresa no Supabase e cache local — nas próximas conferências, o arquivo abre automaticamente sem pedir senha novamente.',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
        guide: {
          moduleGroup: 'system',
          moduleLabel: 'Conferência Caixa • Upload Inteligente de Planilhas',
          purpose: 'Evitar que o operador precise digitar todos os dias a senha fixa de relatórios protegidos (especialmente Relatorio-Vendas-C6Pay_Detalhado), pedindo a senha apenas na primeira vez e automatizando o desbloqueio em todos os envios futuros.',
          whereToAccess: [
            '1. Menu Lateral Esquerdo ➔ Conferência Caixa (/conferencia-caixa)',
            '2. Clique em "Carregar Arquivos" e envie a planilha protegida (ex.: Relatorio-Vendas-C6Pay_Detalhado.xlsx)',
            '3. Na 1ª vez, digite os 6 primeiros dígitos do CNPJ (ou cole o CNPJ inteiro) no modal exibido e mantenha marcado "Salvar senha fixa para esta empresa"',
            '4. Gerenciamento opcional: Aba "Auditor IA & Fórmula 1" ➔ Bloco "Senhas Fixas Memorizadas de Planilhas"'
          ],
          howToTest: [
            '1. Em Conferência Caixa (/conferencia-caixa), envie uma planilha Relatorio-Vendas-C6Pay_Detalhado protegida por senha.',
            '2. Informe a senha na 1ª vez pelo modal que abre automaticamente e clique em "Desbloquear e Salvar Senha".',
            '3. Clique em "Nova Conferência" (ou recarregue a página) e envie a planilha novamente: ela abrirá direto com o selo "Auto-desbloqueada", sem pedir senha.'
          ],
          uiSnapshot: {
            screenTitle: 'Tela: Conferência Caixa (/conferencia-caixa) ➔ Dropzone & Modal de Senha',
            contextElements: ['📤 Carregar Arquivos', '🔒 Relatorio-Vendas-C6Pay_Detalhado.xlsx', '🔑 Auto-desbloqueada'],
            targetButtonLabel: '🔓 Desbloquear e Salvar Senha',
            targetButtonPosition: 'Modal automático no 1º envio protegido + selo "Auto-desbloqueada" nos envios seguintes',
            visualPreviewVariant: 'chat-history-sync'
          },
          quickAction: {
            label: 'Abrir Conferência Caixa',
            route: '/conferencia-caixa'
          }
        }
      },
      {
        id: 'imp-cash-password-security-controls-837',
        category: 'improvements',
        title: 'Selo "Auto-desbloqueada", Desbloqueio em Lote e Painel Mascarado de Senhas Fixas',
        description: 'Planilhas abertas automaticamente exibem o selo "Auto-desbloqueada" nos cards de upload; entradas de senha ficam isoladas fora do texto da Fórmula 1 e do prompt da IA, podendo ser reveladas ou removidas ("Esquecer") na aba Auditor IA & Fórmula 1 caso a senha da empresa mude.',
        tag: 'MELHORIA',
        badgeColor: 'bg-cyan-500/20 text-cyan-300 border-cyan-500/30'
      }
    ]
  },
  {
    version: '8.3.6',
    date: '2026-11-22',
    summary: 'Novo Módulo Completo de Conferência de Caixa (PDV × Bancos OFX × Rede × C6 Pay) com Fórmula 1 Determinística, Auditor IA, Datas pt-BR e Resiliência de Chunks',
    notes: [
      {
        id: 'feat-conferencia-caixa-module-836',
        category: 'features',
        title: 'Novo Módulo "Conferência Caixa" no Menu Lateral com Conciliação Automática Multi-Arquivos',
        description: 'Nova tela em /conferencia-caixa abaixo de Respostas Prontas para carregar juntos PlanilhaRecebimento, RelConferencia, Fechamento .txt, extratos OFX (C6/Itaú), Rede e C6 Pay (inclusive .xlsx protegidos por senha), cruzando centavo a centavo com deduplicação C6 Pay × OFX, rascunho automático ao navegar entre telas e persistência multi-tenant no Supabase.',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
        guide: {
          moduleGroup: 'system',
          moduleLabel: 'Financeiro & Auditoria • Conferência de Caixa',
          purpose: 'Eliminar horas de conferência manual cruzando automaticamente PDV, extratos bancários e maquininhas em segundos, apontando exatamente o que bateu, faltou, sobrou ou mudou de forma de pagamento.',
          whereToAccess: [
            '1. Menu Lateral Esquerdo ➔ Conferência Caixa (/conferencia-caixa)',
            '2. Clique em "Carregar Arquivos" e envie juntos os relatórios do dia (.xlsx, .csv, .ofx, .txt)',
            '3. Clique em qualquer linha do Espelho (Saldo em Dinheiro, Cartão, Pix, Pendentes) ou nos cartões de indicadores para abrir a auditoria em tela cheia'
          ],
          howToTest: [
            '1. Acesse Conferência Caixa no menu lateral logo abaixo de Respostas Prontas.',
            '2. Suba os relatórios do fechamento diário e observe o placar de Saúde do Caixa.',
            '3. Clique em "Saldo em Dinheiro" para abrir a conciliação em tela cheia e testar mover uma venda ou preencher o campo Real.'
          ],
          uiSnapshot: {
            screenTitle: 'Tela: Menu Lateral ➔ Conferência Caixa (/conferencia-caixa)',
            contextElements: ['💬 Respostas Prontas', '⚖️ Conferência Caixa', '📊 Espelho & Gaveta'],
            targetButtonLabel: '⚖️ Conferência Caixa',
            targetButtonPosition: 'Menu lateral esquerdo, imediatamente abaixo de "Respostas Prontas"',
            visualPreviewVariant: 'chat-history-sync'
          },
          quickAction: {
            label: 'Abrir Conferência Caixa',
            route: '/conferencia-caixa'
          }
        }
      },
      {
        id: 'imp-cash-reconciliation-workbench-ux-836',
        category: 'improvements',
        title: 'Espelho Interativo em Tela Cheia, Ajuste Manual de Forma e 6 Indicadores Clicáveis',
        description: 'Linhas zeradas ocultadas por padrão no Espelho RelConferencia, campo Real de Saldo em Dinheiro liberado para digitação direta, modal de conciliação em tela cheia (createPortal) com reclassificação manual reversível (Dinheiro ↔ Cartão ↔ Pix ↔ Pendente) e abertura detalhada ao clicar nos 6 cartões operacionais (Taxas Cartão, Líquido Digital, Cancelados, Descontos, Taxa Entrega + Casa e Pessoas).',
        tag: 'MELHORIA',
        badgeColor: 'bg-cyan-500/20 text-cyan-300 border-cyan-500/30'
      },
      {
        id: 'fix-cash-ptbr-dates-empty-state-layout-836',
        category: 'fixes',
        title: 'Padronização de Datas pt-BR (19/11 e 19/11/2026) & Refino Responsivo sem Extravasamento',
        description: 'Corrigida exibição de datas para formato brasileiro (DD/MM e DD/MM/YYYY) no gráfico histórico, dropdowns, cabeçalhos, cartões de arquivo e alertas de virada C6 Pay; removido painel comprimido com canais zerados no Empty State em favor do histórico em largura total (CashHealthHistoryCard) e eliminada quebra do sinal "-" e truncamentos em notebooks e celulares.',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-amber-500/20 text-amber-300 border-amber-500/30'
      },
      {
        id: 'fix-lazy-chunk-retry-and-hmr-port-836',
        category: 'fixes',
        title: 'Recuperação Resiliente de Módulos Dinâmicos (lazyWithRetry) e ErrorBoundary Interativo',
        description: 'Corrigido o travamento permanente de sessionStorage (lazy_chunk_reloaded) que impedia recarga automática em falhas subsequentes de importação dinâmica, adicionada retentativa automática antes do reload e incluídos botões de Recarregar Aplicativo / Tentar Novamente no ErrorBoundary.',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-amber-500/20 text-amber-300 border-amber-500/30'
      }
    ]
  },
  {
    version: '8.3.4',
    date: '2026-11-22',
    summary: 'Proteção Anti-Atropelamento da I.A Pós-Envio Humano/Pix (Frontend + Motor v8.2.4) e Correção de Atualização de Conversas',
    notes: [
      {
        id: 'fix-human-ai-pause-cooldown-834',
        category: 'fixes',
        title: 'Proteção da Pausa Humana da I.A em Envios Manuais e Após Resolver Ticket',
        description: 'Quando um operador envia uma mensagem ao cliente (ex.: envio de chave Pix pelo painel ou aparelho WhatsApp) e o ticket é resolvido em seguida, a I.A agora respeita a janela ativa de 30 minutos de tutela humana (shouldPreserveHumanAiPauseOnResolve + guarda no Motor v8.2.4), evitando respostas automáticas indevidas até que haja retomada explícita.',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-amber-500/20 text-amber-300 border-amber-500/30'
      },
      {
        id: 'fix-update-conversation-field-conv-834',
        category: 'fixes',
        title: 'Estabilização de updateConversationField e Eliminação de "Erro ao atualizar campo da conversa"',
        description: 'Corrigido ReferenceError (conv is not defined) quando a conversa já estava carregada em memória (auto-atribuição em envios, alteração manual de atendente e reabertura de adiamentos), adicionada validação estrita de UUID em messages.instance_id, checagem pré-otimista de status snoozed e whitelist de colunas enviadas ao PostgreSQL.',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-amber-500/20 text-amber-300 border-amber-500/30'
      },
      {
        id: 'imp-sync-human-guard-motor-834',
        category: 'improvements',
        title: 'Sincronização da Guarda Humana entre EventProcessor, AutomationWorker e Modal de Resolução',
        description: 'EventProcessor e AutomationWorker (v8.2.4) passaram a consultar mensagens recentes de operadores nos últimos 30 minutos antes de devolver a conversa ao modo bot, exibindo no modal de resolução o aviso claro de espera ativa para não atropelar o atendimento humano.',
        tag: 'MELHORIA',
        badgeColor: 'bg-cyan-500/20 text-cyan-300 border-cyan-500/30'
      }
    ]
  },
  {
    version: '8.3.3',
    date: '2026-11-20',
    summary: 'Persistência Definitiva do Switch Robô I.A ao Fechar/Reabrir com Cache por Empresa e Confirmação Real no Banco',
    notes: [
      {
        id: 'fix-global-ai-persistence-reopen-833',
        category: 'fixes',
        title: 'Correção do Reset do Botão "Robô I.A" para Ativo ao Fechar e Reabrir',
        description: 'Eliminado o falso estado "Robô I.A Ativo" exibido na reabertura do aplicativo quando a I.A global já estava desativada em companies.global_ai_enabled: o estado agora inicializa imediatamente a partir do cache isolado por empresa, executa fallback estritamente autorizado caso o RLS retorne vazio antes da hidratação do JWT e re-sincroniza automaticamente nos eventos SIGNED_IN/TOKEN_REFRESHED e Realtime.',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-amber-500/20 text-amber-300 border-amber-500/30'
      },
      {
        id: 'imp-global-ai-write-confirmation-833',
        category: 'improvements',
        title: 'Confirmação Real de Escrita no PostgreSQL & Proteção Anti-Clique Duplo no Robô I.A',
        description: 'toggleGlobalAi agora serializa alternâncias concorrentes, valida o retorno real da linha atualizada via .select(...).maybeSingle() (detectando falsos sucessos HTTP 204 do PostgREST com 0 linhas por RLS), preserva os demais campos de companies.settings, exibe alerta revertendo estado em falha e confirma em toast quando o Robô I.A é pausado.',
        tag: 'MELHORIA',
        badgeColor: 'bg-cyan-500/20 text-cyan-300 border-cyan-500/30'
      }
    ]
  },
  {
    version: '8.3.2',
    date: '2026-11-20',
    summary: 'Pausa Imediata da I.A em Qualquer Envio de Operador (Motor v8.2.3), Botão DevLogger Compacto com Alerta Sonar de Erros e Sincronização RAG Exclusiva vs Global no Submenu da Caixa',
    notes: [
      {
        id: 'feat-inbox-rag-sync-scope-prompt-832',
        category: 'features',
        title: 'Sincronizar Conversas no RAG no Submenu da Caixa (Exclusiva vs Global)',
        description: 'O submenu dos três pontinhos (⋮) de cada caixa agora apresenta diretamente a ação "Sincronizar Conversas no RAG" e pergunta antes da execução se o conhecimento filtrado das conversas reais deve ser aplicado exclusivamente para a caixa escolhida ou de forma Global para toda a empresa (invalidando o cache comportamental de todas as caixas).',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
        guide: {
          moduleGroup: 'system',
          moduleLabel: 'Caixas de Entrada • Sincronização Histórica RAG 2.0',
          purpose: 'Permitir que você extraia aprendizados e comportamento real de atendimento do histórico inteiro de uma caixa específica e escolha conscientemente se o conhecimento alimentará apenas aquela caixa ou toda a empresa globalmente.',
          whereToAccess: [
            '1. Menu Lateral Esquerdo ➔ Todas as conversas ➔ Lista de Caixas (ex: Android, iPhone)',
            '2. Clique nos três pontinhos (⋮) ao lado da caixa desejada',
            '3. Clique em "Sincronizar Conversas no RAG" e selecione "Exclusivamente nesta Caixa" ou "Global — Empresa Inteira"'
          ],
          howToTest: [
            '1. Na barra lateral, passe o cursor sobre uma caixa (ex: Android) e clique no menu ⋮.',
            '2. Selecione "Sincronizar Conversas no RAG".',
            '3. Confirme que o modal exibe os dois cartões de alcance (Caixa Isolada vs Empresa Inteira Global) antes de iniciar a vetorização.'
          ],
          uiSnapshot: {
            screenTitle: 'Tela: Barra Lateral ➔ Submenu da Caixa (⋮)',
            contextElements: ['📱 Caixa Android / iPhone', '⋮ Submenu da Caixa', '🌐 Global vs 🔒 Exclusiva'],
            targetButtonLabel: '🧠 Sincronizar Conversas no RAG',
            targetButtonPosition: 'Primeira opção destacada ao abrir o menu ⋮ de qualquer caixa',
            visualPreviewVariant: 'chat-history-sync'
          },
          quickAction: {
            label: 'Abrir Painel & Testar (/chat)',
            route: '/chat'
          }
        }
      },
      {
        id: 'feat-devlogger-compact-sonar-832',
        category: 'features',
        title: 'Botão Flutuante DevLogger Compacto com Alerta Sonar de Erros',
        description: 'O indicador flutuante do Antigravity DevLogger foi reduzido para formato compacto (36x36px) para não interferir na área de atendimento e ganhou efeito visual de alerta (sonar pulsante carmesim/âmbar, halo luminoso e ícone de alerta com contador) sempre que houver erros registrados.',
        tag: 'NOVIDADE',
        badgeColor: 'bg-indigo-500/20 text-indigo-300 border-indigo-500/30',
        guide: {
          moduleGroup: 'system',
          moduleLabel: 'Monitoramento • Antigravity DevLogger Cockpit',
          purpose: 'Manter a tela limpa no dia a dia com um ícone discreto, mas chamar atenção imediatamente sempre que ocorrer qualquer erro de execução ou comunicação para diagnóstico rápido.',
          whereToAccess: [
            '1. Canto inferior direito (ou posição personalizada arrastada na tela)',
            '2. Quando houver qualquer erro em logs (type === error), o botão alterna automaticamente para vermelho/âmbar pulsante com ondas sonar'
          ],
          howToTest: [
            '1. Observe o tamanho compacto (36x36px) do botão flutuante do DevLogger.',
            '2. Caso exista ao menos 1 erro no histórico do DevLogger, confirme os anéis sonar e a badge âmbar com a contagem; ao clicar, o Cockpit abre para inspeção.'
          ],
          uiSnapshot: {
            screenTitle: 'Tela: Botão Flutuante do Antigravity DevLogger',
            contextElements: ['>_ Indicador Compacto 36px', '🚨 Alerta Sonar Carmesim', '🔢 Badge Âmbar de Erros'],
            targetButtonLabel: '⚠️ Cockpit DevLogger',
            targetButtonPosition: 'Botão flutuante arrastável sobre a interface (padrão inferior direito)',
            visualPreviewVariant: 'hub-account-limits'
          }
        }
      },
      {
        id: 'fix-immediate-ai-pause-on-operator-send-832',
        category: 'fixes',
        title: 'Pausa Imediata do Robô I.A em Qualquer Envio de Operador (CRM Web & WhatsApp Celular)',
        description: 'Eliminadas condições de corrida no servidor (motor v8.2.3) e no frontend: o envio humano via texto, áudio, imagem, PDF, resposta pronta, cartão vCard, encaminhamento ou direto pelo celular/WhatsApp Web (inclusive eventos companion append recentes) agora cancela respostas em geração em 0ms, bloqueia novas execuções do AutomationWorker/FlowEngine e atualiza a conversa para open com ai_paused=true.',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-amber-500/20 text-amber-300 border-amber-500/30'
      }
    ]
  },
  {
    version: '8.3.1',
    date: '2026-11-20',
    summary: 'Blindagem de Entrega & Recibos WhatsApp (Não-Regressão delivered ➔ SERVER_ACK, Motor v8.2.2) e Isolamento Estrito do Seletor de Empresas',
    notes: [
      {
        id: 'fix-receipt-non-regression-831',
        category: 'fixes',
        title: 'Proteção contra Regressão de Checkmarks (delivered ➔ SERVER_ACK) & Correção de Ingestão',
        description: 'Corrigida condição de corrida em que recibos de sincronização tardios (SERVER_ACK) sobrescreviam mensagens já entregues (✓✓) no banco e na interface em tempo real, além de blindagem monotônica em updateMessageLocally/scheduleStatusReconciliation no chatStore e eliminação definitiva do erro isHistory is not defined no servidor Node (server v8.2.2).',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-amber-500/20 text-amber-300 border-amber-500/30'
      },
      {
        id: 'imp-workspace-switcher-strict-auth-831',
        category: 'improvements',
        title: 'Isolamento Estrito das Empresas Vinculadas no Seletor de Workspace',
        description: 'Refatorado o carregamento em MainSidebar e WorkspaceSwitcherPopover via resolveStrictlyAuthorizedCompanyIds para listar exclusivamente as empresas associadas ao usuário autenticado (tenant_id, allowed_companies e propriedade por e-mail), sem expansão global indevida.',
        tag: 'MELHORIA',
        badgeColor: 'bg-cyan-500/20 text-cyan-300 border-cyan-300/30'
      }
    ]
  },
  {
    version: '8.3.0',
    date: '2026-11-20',
    summary: 'Novo Seletor & Trocador de Empresas (Portal Flutuante Desktop & Bottom Sheet Mobile) com Busca Instantânea, Grupo Econômico e Correção de Corte/Lista Vazia',
    notes: [
      {
        id: 'feat-workspace-switcher-portal-830',
        category: 'features',
        title: 'Seletor & Trocador de Empresas Redesenhado (Portal + Busca + Mobile Bottom Sheet)',
        description: 'Reconstrução completa do menu de troca de empresa na barra lateral (WorkspaceSwitcherPopover via createPortal no body com z-[99999]): nunca é cortado na borda de 260px nem escondido atrás do painel de chat, conta com busca instantânea por nome/e-mail, navegação por teclado (↑/↓/Enter/Esc), badges "Ativa" e "Grupo", Skeleton Loader durante carregamento e conversão automática para Bottom Sheet ergonômica (alvos >= 48px) em celulares.',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
        guide: {
          moduleGroup: 'system',
          moduleLabel: 'Barra Lateral • Seletor & Trocador de Empresas',
          purpose: 'Permitir visualizar e alternar com rapidez entre todas as empresas vinculadas (Multi-Empresa, Grupo Econômico, allowed_companies ou Painel Master) sem cortes visuais, sem sobreposição por painéis vizinhos e sem listas vazias.',
          whereToAccess: [
            '1. Menu Lateral Esquerdo ➔ Topo da Barra (nome da empresa atual + seta ▼)',
            '2. Clique no card da empresa para abrir o Seletor Flutuante (ou Bottom Sheet no celular)',
            '3. Digite na busca instantânea ou clique diretamente na empresa desejada para entrar, ou use o botão inferior para abrir o Painel Master (/admin)'
          ],
          howToTest: [
            '1. No topo esquerdo da barra lateral, clique no nome da empresa atual ou no botão da seta (▼).',
            '2. Confirme que o painel abre totalmente visível acima das demais áreas (sem cortar "Cadastrar Nova Empresa (Painel Master)") e lista suas empresas vinculadas com o selo "Ativa" na atual.',
            '3. No celular ou janela estreita, confirme que o seletor abre em formato de gaveta inferior (Bottom Sheet) fluida e responsiva.'
          ],
          uiSnapshot: {
            screenTitle: 'Tela: Barra Lateral Esquerda ➔ Topo da Empresa Atual',
            contextElements: ['🏢 Avatar + Nome da Empresa', '📊 X empresas vinculadas', '🛡️ Painel Master (/admin)'],
            targetButtonLabel: '▼ Trocar Empresa (Topo)',
            targetButtonPosition: 'Canto superior esquerdo da barra lateral, ao lado do nome da empresa ativa',
            visualPreviewVariant: 'chat-history-sync'
          },
          quickAction: {
            label: 'Testar no Painel (/chat)',
            route: '/chat'
          }
        }
      },
      {
        id: 'fix-workspace-list-empty-fallback-830',
        category: 'fixes',
        title: 'Correção Definitiva de Lista Vazia no Trocador de Empresas & Sincronização Multi-Storage',
        description: 'Corrigido fetchCompanies em MainSidebar.tsx para considerar allowed_companies também para administradores, unir empresas do mesmo economic_group_id e e-mail, re-sincronizar após hidratação do JWT via onAuthStateChange, sincronizar localStorage e sessionStorage no handleSwitchWorkspace e garantir fallback da empresa ativa sem exibir bloco vazio.',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-amber-500/20 text-amber-300 border-amber-500/30'
      }
    ]
  },
  {
    version: '8.2.9',
    date: '2026-11-20',
    summary: 'Blindagem Anti-Travamento Ponta a Ponta: Índice (tenant_id, timestamp DESC) contra Timeouts 57014 no Supabase, Timeout 18s + Fallback no Gatekeeper RAG e Timeouts de Rede no Frontend',
    notes: [
      {
        id: 'fix-postgres-messages-tenant-index-829',
        category: 'fixes',
        title: 'Índice Composto na Tabela messages (tenant_id, timestamp DESC) & Proteção de Relatórios',
        description: 'Eliminado o erro 57014 (canceling statement due to statement timeout) em consultas globais de mensagens por empresa com a criação automática de idx_messages_tenant_timestamp nas migrações do servidor (server v8.2.1), janela timeout estendida para DDL e limite protetor de 400 linhas nos relatórios de atendimentos resolvidos.',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-amber-500/20 text-amber-300 border-amber-500/30'
      },
      {
        id: 'fix-rag-timeouts-and-polling-829',
        category: 'improvements',
        title: 'Timeouts Explícitos no Gatekeeper IA (18s) & Requisições Frontend RAG 2.0 (AbortController)',
        description: 'Adicionada corrida com timeout de 18s na chamada Gemini do Gatekeeper (/api/v1/knowledge/analyze) com fallback curatorial automático imediato, fetchWithTimeout (10s–45s) em toda a Base de Conhecimento (/knowledge) e AddRagModal, além de correção do polling com useRef para evitar requisições concorrentes ou congelamentos de interface.',
        tag: 'MELHORIA',
        badgeColor: 'bg-cyan-500/20 text-cyan-300 border-cyan-300/30'
      }
    ]
  },
  {
    version: '8.2.8',
    date: '2026-11-20',
    summary: 'RAG 2.0 de Última Geração (Gatekeeper Pré-Ingestão IA, Auditoria & Higienização em 1 Clique, Busca Híbrida PT-BR, Escopo & Análise Profunda por Caixa), Retomada de IA e Isolamento Estrito por Tenant',
    notes: [
      {
        id: 'feat-rag-v2-gatekeeper-studio-828',
        category: 'features',
        title: 'Base de Conhecimento RAG 2.0 com Gatekeeper IA, Auditoria Forense & Análise Profunda por Caixa',
        description: 'Reconstrução completa da Base de Conhecimento (/knowledge) com visual SaaS dual light/dark, Gatekeeper pré-ingestão via Gemini 2.5 Flash que detecta redundâncias/ruído/PII e refatora documentos antes de vetorizar, Auditoria de Saúde 0–100% com Higienização em 1 clique, Buscador Híbrido (pgvector HNSW iterative_scan + Full-Text PT-BR + RRF + MMR), Análise Profunda por Caixa em 10 camadas (escopo Global vs Caixa com Playbook de Comportamento) e AddRagModal saneado no Chat.',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
        guide: {
          moduleGroup: 'system',
          moduleLabel: 'Configurações • Base de Conhecimento Global & por Caixa (RAG 2.0)',
          purpose: 'Garantir que os robôs e a Luna IA consultem uma base de conhecimento limpa, sem lixo, duplicidades ou vazamento de PII, mantendo saúde de 100% nos vetores e permitindo regras exclusivas por Caixa de Entrada.',
          whereToAccess: [
            '1. Menu Lateral Esquerdo ➔ Configurações ➔ Base de Conhecimento (/knowledge)',
            '2. Confira no topo o Score de Saúde RAG 2.0 e clique em "Auditoria & Higienização" caso haja duplicidades ou alertas',
            '3. Para inserir conteúdo novo, arraste um arquivo ou clique em "Colar Texto / Analisar IA" para revisar e refatorar no Gatekeeper antes de gravar',
            '4. Use "Aprender de uma Caixa (10 Camadas)" para minerar conhecimento limpo direto do histórico de WhatsApp'
          ],
          howToTest: [
            '1. Acesse Configurações ➔ Base de Conhecimento (/knowledge) e confira a contagem real de fragmentos no pgvector e o Score de Saúde.',
            '2. No bloco "Testar Busca Híbrida (RAG 2.0)", pesquise um produto, preço, horário ou política e inspecione os chunks e o preview do prompt.',
            '3. Abra "Colar Texto / Analisar IA", cole um rascunho ou texto repetido e confirme que o Gatekeeper detecta duplicidade ou sugere refatoração limpa antes de salvar.'
          ],
          uiSnapshot: {
            screenTitle: 'Tela: Base de Conhecimento RAG 2.0 (/knowledge) ➔ Gatekeeper, Auditoria & Busca Híbrida',
            contextElements: ['📊 Saúde RAG 2.0 (%)', '🧹 Auditoria & Higienização', '⚡ Testar Busca Híbrida', '🤖 Aprender de uma Caixa'],
            targetButtonLabel: '✨ Colar Texto / Analisar IA',
            targetButtonPosition: 'Zona de Ingestão Inteligente no topo da Base de Conhecimento (/knowledge)',
            visualPreviewVariant: 'chat-history-sync'
          },
          quickAction: {
            label: 'Abrir Base de Conhecimento RAG 2.0',
            route: '/knowledge'
          }
        }
      },
      {
        id: 'imp-rag-v2-sql-worker-828',
        category: 'improvements',
        title: 'Motor RAG v8.2.0: Correção da RPC Ambígua (PGRST203), Chunking de Produtos & Dedup Semântico',
        description: 'Eliminada a sobrecarga de match_knowledge_chunks que causava falha silenciosa no Supabase, criado índice GIN PT-BR + RPC híbrida match_knowledge_chunks_hybrid com hnsw.iterative_scan e suporte a instance_id, chunking estrutural <= 135 palavras para caber na janela de 256 tokens do MiniLM e bloqueio de duplicidades no auto-rag-trainer e sync de cardápio.',
        tag: 'MELHORIA',
        badgeColor: 'bg-cyan-500/20 text-cyan-300 border-cyan-300/30'
      },
      {
        id: 'imp-resume-ai-operator-remote-828',
        category: 'improvements',
        title: 'Retomada de IA (/resume-ai), Badge de Operador/Bot & Isolamento Strict do Acesso Remoto',
        description: 'Adicionado endpoint /api/v1/messages/resume-ai para reativar orquestradores/especialistas de IA sob demanda, rastreamento explícito de operator_name e bot_name nas mensagens enviadas pelo painel ou aparelho, e isolamento estrito default-deny por tenant no Acesso Remoto X-Point.',
        tag: 'MELHORIA',
        badgeColor: 'bg-cyan-500/20 text-cyan-300 border-cyan-300/30'
      }
    ]
  },
  {
    version: '8.2.7',
    date: '2026-11-17',
    summary: 'Menu Unificado no Funil (Escopo de Busca & Filtros Ocultos), Proteção Estrita de Nomes de Contatos (Fim do Bug LOCASERV) e Fallback para Telefone',
    notes: [
      {
        id: 'imp-unified-funnel-menu-827',
        category: 'improvements',
        title: 'Menu de Busca & Filtros Unificado e Oculto no Ícone do Funil (Sem Barra Horizontal)',
        description: 'Todos os menus de escopo de pesquisa ("Tudo | Contato | Empresa | Mensagens") e filtros de conversas ("Tudo | Não Lidas | Minhas | Favoritas | Etiquetas | Bloqueados") agora ficam ocultos por padrão para manter a lista limpa e aparecem organizados em um painel único ao clicar no ícone do funil (▽), sem corte lateral e com botão rápido "Limpar filtros" e indicador visual quando ativo.',
        tag: 'MELHORIA',
        badgeColor: 'bg-cyan-500/20 text-cyan-300 border-cyan-300/30',
        guide: {
          moduleGroup: 'chat-header',
          moduleLabel: 'Chat ao Vivo (/chat) • Busca & Painel de Filtros no Funil',
          purpose: 'Deixar o topo da lista de conversas mais limpo no dia a dia sem perder o acesso rápido aos escopos de busca (Contato, Empresa, Mensagens) e filtros (Não Lidas, Minhas, Favoritas, Etiquetas, Bloqueados).',
          whereToAccess: [
            '1. Menu Lateral Esquerdo ➔ Conversas (/chat)',
            '2. Ao lado da barra "Pesquisar contato, empresa, CNPJ ou msg...", clique no ícone de funil (▽)',
            '3. Escolha o escopo em "Buscar em:" (Tudo, Contato, Empresa, Mensagens) ou filtre em "Filtrar conversas:" e clique novamente no funil para recolher'
          ],
          howToTest: [
            '1. Acesse Conversas (/chat) e confirme que a lista inicia limpa, sem menus nem barra de rolagem horizontal abaixo da pesquisa.',
            '2. Clique no ícone do funil (▽), selecione "Contato" ou "Não Lidas", clique no funil novamente e note o ponto verde indicando filtro ativo.',
            '3. Reabra o funil e clique em "Limpar filtros" para voltar tudo para "Tudo" em 1 clique.'
          ],
          uiSnapshot: {
            screenTitle: 'Tela: Chat ao Vivo (/chat) ➔ Barra de Busca + Botão Funil (▽)',
            contextElements: ['🔍 Pesquisar contato, empresa, CNPJ ou msg...', '▽ Funil', 'Buscar em: Tudo | Contato | Empresa | Mensagens', 'Filtrar conversas: Tudo | Não Lidas | Minhas | Favoritas | Etiquetas | Bloqueados'],
            targetButtonLabel: '👆 Ícone do Funil (▽)',
            targetButtonPosition: 'Ao lado direito da caixa de pesquisa no topo da lista de conversas (/chat)',
            visualPreviewVariant: 'chat-history-sync'
          },
          quickAction: {
            label: 'Abrir Chat ao Vivo (/chat)',
            route: '/chat'
          }
        }
      },
      {
        id: 'fix-contact-name-protection-locaserv-827',
        category: 'fixes',
        title: 'Correção Definitiva de Renomeação Indevida de Contatos ("LOCASERV") & Fallback para Telefone',
        description: 'Corrigida a automação "extract_contact_name" no PostgreSQL (apply_message_automations), no Listener Realtime (chatStore.ts) e no Backend Baileys v8.1.9 para nunca processar mensagens enviadas pela equipe/bot ou blocos de Pix ("Nome: LOCASERV...") nem sobrescrever contatos já nomeados. Contatos cujo nome não puder ser obtido mantêm estritamente o número de telefone aguardando cadastro.',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-amber-500/20 text-amber-300 border-amber-500/30'
      }
    ]
  },
  {
    version: '8.2.6',
    date: '2026-11-17',
    summary: 'Busca Inteligente por Escopo (Tudo, Contato, Empresa, Mensagens + Salto Contextual), Resolução Otimista Instantânea (<150ms) e Cabeçalho Responsivo (Container Queries)',
    notes: [
      {
        id: 'feat-scoped-deep-search-826',
        category: 'features',
        title: 'Novo Filtro Inteligente por Escopo (Tudo, Contato, Empresa e Mensagens) + Salto "Ver na conversa"',
        description: 'Implementado seletor de escopo direto na barra de busca do Chat (/chat) com motor normalizado (chatSearch.ts) tolerante a acentos, pontuação de telefone/CNPJ e sanitização PostgREST: "Contato" filtra rápido sem varrer histórico de mensagens, "Empresa" encontra contatos vinculados via company_ids/razão social/fantasia/CNPJ, e "Mensagens" busca dentro de conversas e anotações CRM com janela otimizada (180 dias + fallback Full-Text Search) exibindo trecho destacado no card e banner com botão "Ver na conversa" para pular direto à mensagem histórica.',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
        guide: {
          moduleGroup: 'chat-header',
          moduleLabel: 'Chat ao Vivo (/chat) • Busca & Filtros de Conversas',
          purpose: 'Permitir localizar rapidamente qualquer atendimento por nome do contato, telefone, empresa vinculada, CNPJ ou palavra citada meses atrás dentro das mensagens, mantendo performance alta mesmo em "Todas as Caixas".',
          whereToAccess: [
            '1. Menu Lateral Esquerdo ➔ Conversas (/chat)',
            '2. Selecione "Todas as Caixas" ou as caixas desejadas no topo da lista',
            '3. Clique na barra "Pesquisar contato, empresa, CNPJ ou msg..." e escolha o filtro logo abaixo: "Tudo", "Contato", "Empresa" ou "Mensagens"',
            '4. Ao abrir um chat encontrado por mensagem antiga, clique em "Ver na conversa" no banner superior para saltar e destacar a mensagem exata'
          ],
          howToTest: [
            '1. Com "Todas as Caixas" selecionado, pesquise uma palavra citada dentro de uma conversa (ex.: "Aytek") nos modos "Tudo" ou "Mensagens".',
            '2. Confira os cards retornados com o trecho destacado ("Msg • dd/MM"), clique em um atendimento antigo e clique em "Ver na conversa" no topo do chat.',
            '3. Alterne para "Empresa" e busque parte do nome de uma empresa cliente (ex.: "Zanini") para listar imediatamente todos os contatos vinculados a ela.'
          ],
          uiSnapshot: {
            screenTitle: 'Tela: Chat ao Vivo (/chat) ➔ Barra de Busca & Chips de Escopo',
            contextElements: ['Todas as Caixas', '🔍 Pesquisar contato, empresa, CNPJ ou msg...', 'Tudo', 'Contato', 'Empresa', 'Mensagens'],
            targetButtonLabel: '👆 Tudo | Contato | Empresa | Mensagens',
            targetButtonPosition: 'Logo abaixo do campo de busca na barra lateral de conversas (/chat)',
            visualPreviewVariant: 'chat-history-sync'
          },
          quickAction: {
            label: 'Abrir Chat & Testar Nova Busca Agora',
            route: '/chat'
          }
        }
      },
      {
        id: 'fix-all-boxes-search-and-timeout-826',
        category: 'fixes',
        title: 'Correção da Busca em "Todas as Caixas" & Eliminação de Timeouts/Erros 400/500 no Supabase',
        description: 'Corrigida a lógica de searchGlobalContacts que associava instance_id="all" às conversas retornadas quando "Todas as Caixas" estava ativo (perdendo histórico e etiquetas). Removida referência à coluna inexistente push_name no banco (400), aplicadas consultas em 2 fases progressivas com cancelamento sequencial e cache LRU de 45s, e calibrada a busca de mensagens para janela de 180d + FTS nativo sem estourar statement_timeout (57014).',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-amber-500/20 text-amber-300 border-amber-500/30'
      },
      {
        id: 'imp-optimistic-resolve-and-realtime-storm-826',
        category: 'improvements',
        title: 'Resolução Otimista Instantânea (<150ms) & Fim da Tempestade de PATCH Realtime',
        description: 'Refatorados executeResolve, handleResolveConversation, resolveConversation e reopenConversation para atualizar o estado e trocar para o próximo ticket em 1 único frame (<150ms vs >20s antes), rodando gravação de mensagem, atualização de conversa/contato, chat_tickets e análise IA em paralelo/background com rollback seguro. Eliminado loop infinito de PATCH unread_count no listener Realtime, reduzido getTicketResolutionDate para 1 query LIMIT 1 e removido AnimatePresence popLayout dos cards da sidebar.',
        tag: 'MELHORIA',
        badgeColor: 'bg-cyan-500/20 text-cyan-300 border-cyan-300/30',
        guide: {
          moduleGroup: 'chat-header',
          moduleLabel: 'Chat ao Vivo (/chat) • Botão Resolver & Fila de Tickets',
          purpose: 'Permitir que operadores finalizem e troquem de atendimento instantaneamente ao clicar em Resolver ou Reabrir, sem travamentos de UI ou congestionamento de rede.',
          whereToAccess: [
            '1. Menu Lateral Esquerdo ➔ Conversas (/chat)',
            '2. Abra qualquer conversa ativa e clique em "✅ Resolver" no cabeçalho superior direito'
          ],
          howToTest: [
            '1. Abra um atendimento e clique em "Resolver". Observe a saída imediata da conversa da fila e a abertura automática do próximo ticket em menos de 1 segundo.',
            '2. Em conversas já resolvidas, clique em "Reabrir" e confirme a restauração instantânea na fila aberta.'
          ],
          uiSnapshot: {
            screenTitle: 'Tela: Chat ao Vivo (/chat) ➔ Botão Resolver Instantâneo',
            contextElements: ['📞 Telefone', '🏢 Empresa', '✅ Resolver', '⋮ Opções'],
            targetButtonLabel: '👆 ✅ Resolver',
            targetButtonPosition: 'Cabeçalho superior direito da conversa ativa no Chat ao Vivo',
            visualPreviewVariant: 'chat-header-modify'
          },
          quickAction: {
            label: 'Testar Fluxo no Chat (/chat)',
            route: '/chat'
          }
        }
      },
      {
        id: 'imp-responsive-chat-header-cq-826',
        category: 'improvements',
        title: 'Cabeçalho do Chat Responsivo com CSS Container Queries (ChatOmniMenu & index.css)',
        description: 'Adicionadas CSS Container Queries (.chat-header-cq) para adaptar os botões e rótulos do cabeçalho conforme a largura real do painel de conversa, evitando sobreposição de botões em telas menores ou split screen.',
        tag: 'MELHORIA',
        badgeColor: 'bg-cyan-500/20 text-cyan-300 border-cyan-300/30'
      }
    ]
  },
  {
    version: '8.2.5',
    date: '2026-11-17',
    summary: 'Blindagem Completa do Envio de Mídia (Preflight Offline/Leitura, Política Inteligente do Storage Supabase & Zero Unhandled Rejections)',
    notes: [
      {
        id: 'fix-media-upload-unhandled-rejection-cascade-825',
        category: 'fixes',
        title: 'Eliminação da Cascata de Falhas no Envio de Arquivos (Failed to fetch / Unhandled Rejection)',
        description: 'Corrigida a cadeia de erros em uploadAndSendMedia e processFiles: agora há verificação antecipada de conexão offline e legibilidade do arquivo (probeFileReadable), reconstrução limpa de FormData em retentativa única com timeout de 45s no /send-media, fila segura com snapshot do FileList (runFileUploadQueue) e tratamento unificado em anexos, drag-and-drop, áudio gravado, editor de imagem e mídia especial — impedindo unhandledrejection e repasse espúrio de [FRONTEND] Failed to fetch para o servidor Node.js.',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-amber-500/20 text-amber-300 border-amber-500/30',
        guide: {
          moduleGroup: 'chat-composer',
          moduleLabel: 'Chat ao Vivo (/chat) • Envio Resiliente de Anexos, Imagens e Áudios',
          purpose: 'Garantir envios de imagens, áudios, vídeos e documentos sem travamentos, sem retentativas infinitas offline e sem disparar erros não tratados no DevLogger ou no servidor Node.js.',
          whereToAccess: [
            '1. Menu Lateral ➔ Conversas (/chat)',
            '2. Abra qualquer atendimento ativo e utilize o botão de clipe (Anexar), arraste um arquivo (Drag & Drop), cole um print ou grave um áudio na barra inferior'
          ],
          howToTest: [
            '1. Envie uma imagem ou documento normalmente e confirme o envio e a entrega em tempo real.',
            '2. Caso teste uma queda de rede momentânea (offline), o app avisa via toast claro e amigável sem gerar erros de Promise Rejection ou [FRONTEND] Failed to fetch no DevLogger (>_) .'
          ],
          uiSnapshot: {
            screenTitle: 'Tela: Chat ao Vivo (/chat) ➔ Barra Inferior de Envio de Mídias',
            contextElements: ['📎 Anexar Arquivo', '🖼️ Colar/Editar Imagem', '🎤 Áudio PTT', '⚡ Envio Resiliente'],
            targetButtonLabel: '👆 Clique Aqui: Clipe de Anexo / Arrastar Arquivo',
            targetButtonPosition: 'Barra inferior de composição de mensagens no ChatDashboard (/chat)',
            visualPreviewVariant: 'chat-album'
          },
          quickAction: {
            label: 'Abrir Chat & Testar Envio Agora',
            route: '/chat'
          }
        }
      },
      {
        id: 'imp-supabase-storage-retry-policy-and-errorlogger-825',
        category: 'improvements',
        title: 'Política Inteligente de Retentativas no Supabase Storage & Filtro Offline no ErrorLogger',
        description: 'O customFetch do Supabase agora usa resolveSupabaseRetryPolicy: interrompe retentativas imediatamente quando o navegador está offline ou abortado, limita escritas no Storage (POST/PUT /storage/v1/object/) a no máximo 1 retentativa rápida (eliminando loops de 13,5s / 5262ms e falsos alertas de oscilação no banco) e protege o supabaseCircuitBreaker contra bloqueios provocados por uploads; errorLogger.ts também ignora persistência remota offline.',
        tag: 'MELHORIA',
        badgeColor: 'bg-cyan-500/20 text-cyan-300 border-cyan-300/30'
      }
    ]
  },
  {
    version: '8.2.4',
    date: '2026-11-16',
    summary: 'Blindagem DevLogger (Correção Definitiva de Corte no Cabeçalho) + Motor Server v8.1.8 (Coalescing Signal lid-mapping, Resiliência getInstanceConfig/Carrinhos & Otimizações ChatDashboard O(1))',
    notes: [
      {
        id: 'fix-devlogger-header-scroll-clipping-824',
        category: 'fixes',
        title: 'Correção Definitiva de Corte e Deslocamento no Cabeçalho do Antigravity DevLogger e ServerLogsTerminal',
        description: 'Eliminado o bug onde bottomRef.current.scrollIntoView() combinado com círculos de glow com margem negativa deslocava scrollTop/scrollLeft dentro do contêiner overflow-hidden, ocultando a Camada 1 do cabeçalho e cortando os botões Server SSE / Supabase / React App / Baileys Ping. Agora apenas o painel interno de logs rola via logsScrollRef e os glows ficam isolados em uma camada própria com trava de scroll (0, 0).',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-amber-500/20 text-amber-300 border-amber-500/30',
        guide: {
          moduleGroup: 'system',
          moduleLabel: 'Antigravity DevLogger (>_) & ServerLogsTerminal (SSE)',
          purpose: 'Garantir visibilidade integral de todos os botões de diagnóstico (Server SSE, Supabase, React App, Baileys Ping, ASTS Suite, Maximizar e Fechar) em Desktop, Tela Cheia e Mobile Bottom Sheet sem deslocamentos ou cortes internos.',
          whereToAccess: [
            '1. Toque ou clique no botão flutuante ">_" (canto inferior direito da tela)',
            '2. Confira no topo do Cockpit toda a Camada 1 (Antigravity COCKPIT, I.A CRM, Copiar, Limpar, Maximizar, Fechar) e a Camada 2 (Server SSE, Supabase, React App, Baileys Ping, ASTS Suite, API Docs)',
            '3. Clique em "Server SSE" para abrir o ServerLogsTerminal e testar o painel mesmo quando novos logs chegam em streaming'
          ],
          howToTest: [
            '1. Abra o DevLogger pelo botão ">_" em Desktop (1440px+) e alterne entre janela flutuante e Maximizar.',
            '2. Verifique se o título "Antigravity" e todos os 6 atalhos da barra superior permanecem 100% visíveis e clicáveis.',
            '3. Redimensione para Mobile e confirme a exibição em Bottom Sheet sem cortes laterais.'
          ],
          uiSnapshot: {
            screenTitle: 'Tela: Antigravity DevLogger (>_) ➔ Cabeçalho Completo & Zero Clipping',
            contextElements: ['Antigravity COCKPIT', 'I.A CRM', 'Server SSE', 'Supabase', 'Baileys Ping'],
            targetButtonLabel: '👆 Botão ">_" ➔ Server SSE / ASTS Suite / Maximizar',
            targetButtonPosition: 'Canto inferior direito (botão flutuante >_) abrindo o Cockpit com cabeçalho de 2 camadas fixo no topo',
            visualPreviewVariant: 'hub-account-limits'
          },
          quickAction: {
            label: 'Abrir Chat & Conferir Cockpit (>_) Agora',
            route: '/chat'
          }
        }
      },
      {
        id: 'imp-chatdashboard-lookup-and-ticket-cache-824',
        category: 'improvements',
        title: 'Otimizações de Performance O(1) na Lista de Conversas & Cache de Ticket Config (ChatDashboard + chatStore)',
        description: 'Substituídas varreduras O(N×M) por mapas indexados em memória (tasksByContactIdMap, myTaskContactIdsSet, agentsByIdMap e companiesLookup) no ChatDashboard, além de consulta única leve LIMIT 1 em getTicketResolutionDate e cache ticketConfig por instância no instanceCache.',
        tag: 'MELHORIA',
        badgeColor: 'bg-cyan-500/20 text-cyan-300 border-cyan-300/30',
        guide: {
          moduleGroup: 'chat-header',
          moduleLabel: 'Chat ao Vivo (/chat) • Performance de Lista & Tickets',
          purpose: 'Acelerar a abertura de conversas, exibição de empresas vinculadas, resolução de tickets e alternância entre caixas de entrada sem travamentos mesmo com milhares de contatos e tarefas.',
          whereToAccess: [
            '1. Menu Lateral ➔ Conversas (/chat)',
            '2. Navegue entre caixas, pesquise contatos e clique em "Resolver" para testar a resposta imediata da UI'
          ],
          howToTest: [
            '1. Abra /chat e alterne rapidamente entre contatos e empresas parceiras.',
            '2. Clique em "Resolver" em um atendimento e observe a fluidez na atualização de status e histórico.'
          ],
          uiSnapshot: {
            screenTitle: 'Tela: Chat ao Vivo (/chat) ➔ Indexação O(1) de Contatos, Tarefas e Empresas',
            contextElements: ['Lista de Conversas', 'Empresas Vinculadas', 'Minhas Tarefas', '✅ Resolver'],
            targetButtonLabel: 'Ir para o Chat ao Vivo (/chat)',
            targetButtonPosition: 'Lista lateral de conversas e cabeçalho de ações do ChatDashboard',
            visualPreviewVariant: 'chat-header-pin'
          },
          quickAction: {
            label: 'Abrir Chat ao Vivo (/chat)',
            route: '/chat'
          }
        }
      },
      {
        id: 'feat-server-v818-signal-and-eventprocessor-resilience-824',
        category: 'features',
        title: 'Backend Engine v8.1.8: Blindagem Signal (lid-mapping Coalescing), Precision Fix de 17 Dígitos & EventProcessor Resiliente',
        description: 'Implementada deduplicação in-flight + cooldown de 8s e cache LRU para 5.000 chaves Signal em auth.js (eliminando tempestades de 1.000+ timeouts em lid-mapping e preservando strings de LIDs com 17+ dígitos sem arredondamento IEEE-754), detecção case-insensitive de TIMEOUT em supabase.js, deduplicação anti-flood (15s) em system_logs e novo módulo resilience.js com Stale-While-Revalidate (60s/300s) em getInstanceConfig e tratamento silencioso de feature-not-implemented em carrinhos (getOrderDetails).',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30'
      }
    ]
  },
  {
    version: '8.2.3',
    date: '2026-11-15',
    summary: 'Redesign UI/UX & Responsividade Total do Antigravity DevLogger e ServerLogsTerminal (Obsidian Cyber Glassmorphism, Bottom Sheets, Modo Panorâmico & Busca no Terminal)',
    notes: [
      {
        id: 'feat-devlogger-cyber-cockpit-823',
        category: 'features',
        title: 'Novo Cockpit Antigravity DevLogger em Obsidian Cyber Glassmorphism, Modo Panorâmico e Submodais Dedicados',
        description: 'Arquitetura modularizada com casca unificada de Bottom Sheets (DevLoggerModalShell), modais elevados para Versões Baileys/Changelog/Endpoints (DevLoggerMetaModals) e painel Gastrofood com KPIs operacionais e inspetor JSON (DevLoggerGastrofoodTab). O Cockpit ganhou modo panorâmico (Maximizar/Restaurar), cabeçalho em 2 camadas sem cortes horizontais e trigger flutuante redesenhado.',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
        guide: {
          moduleGroup: 'system',
          moduleLabel: 'Antigravity Cockpit (>_) • Diagnóstico, Logs & Telemetria',
          purpose: 'Entregar uma central de observabilidade responsiva e confortável em Mobile, Tablet e Desktop (inclusive tela panorâmica), com acesso rápido a diagnósticos SSE/Supabase/Baileys, inspeção cirúrgica de JSONs e leitura limpa de histórico de versões.',
          whereToAccess: [
            '1. Clique no botão flutuante ">_" (canto inferior direito da tela)',
            '2. Use o cabeçalho de 2 camadas para disparar pings (Server SSE, Supabase, React App, Baileys Ping, ASTS Suite, API Docs) ou alternar o modo Panorâmico (Maximizar)',
            '3. Navegue entre as abas Console, Gastrofood, ASTS e E2E / Telemetria, ou clique em Baileys / Novidades / Endpoints na barra de telemetria'
          ],
          howToTest: [
            '1. Abra o botão ">_" no Desktop e clique no ícone de Maximizar para expandir o Cockpit em tela cheia; depois redimensione para viewport Mobile e valide o formato Bottom Sheet.',
            '2. Na aba Console, filtre pelos chips rápidos (Todos, Erros, Migalhas, Node, Alertas) e clique em um card com payload para expandir/recolher o JSON.',
            '3. Clique em "Server SSE" para abrir o ServerLogsTerminal e teste a nova barra de busca (searchQuery) e os filtros rápidos de nível.'
          ],
          uiSnapshot: {
            screenTitle: 'Tela: Antigravity Cockpit (>_) ➔ Cabeçalho 2 Camadas & Bottom Sheet Responsivo',
            contextElements: ['Server SSE', 'Supabase', 'React App', 'Baileys Ping', 'ASTS Suite'],
            targetButtonLabel: '👆 Clique Aqui: Botão >_ (Cockpit) ➔ Maximizar / Filtros Rápidos',
            targetButtonPosition: 'Canto inferior direito (botão flutuante >_) abrindo Bottom Sheet no Mobile ou Cockpit flutuante/panorâmico no Desktop',
            visualPreviewVariant: 'hub-account-limits'
          },
          quickAction: {
            label: 'Abrir Painel & Testar Cockpit (>_) Agora',
            route: '/chat'
          }
        }
      },
      {
        id: 'imp-devlogger-mobile-bottomsheet-search-823',
        category: 'improvements',
        title: 'Responsividade Mobile-First, KPIs na Aba Gastrofood e Busca/Filtros Rápidos no ServerLogsTerminal',
        description: 'Todos os modais do DevLogger e do ServerLogsTerminal (elevado para z-[9999]) agora operam em Mobile Bottom Sheet com alvos táteis >=44px e micro-interação active:scale-95, abas em grade 2x2/4 colunas sem clipping, barra de telemetria e ferramentas recolhíveis no celular, badges KPI (Total/OK/Pendente/Falha) na aba Gastrofood e busca instantânea + filtros (Todos/Erros/Alertas) no terminal do servidor.',
        tag: 'MELHORIA',
        badgeColor: 'bg-cyan-500/20 text-cyan-300 border-cyan-300/30',
        guide: {
          moduleGroup: 'system',
          moduleLabel: 'ServerLogsTerminal (SSE) & Aba Gastrofood',
          purpose: 'Permitir filtrar instantaneamente logs em tempo real do servidor Node.js por texto ou severidade e acompanhar o status de integrações Gastrofood mesmo em telas estreitas de celular.',
          whereToAccess: [
            '1. Abra o botão flutuante ">_" ➔ clique em "Server SSE" para abrir o Terminal de Servidor',
            '2. Digite termos na barra de busca ou alterne entre os filtros Todos, Erros e Alertas',
            '3. Acesse a aba "Gastrofood" no DevLogger para ver os KPIs operacionais e o visualizador Payload/Response JSON'
          ],
          howToTest: [
            '1. No ServerLogsTerminal, pesquise por "QueueProcessor" ou clique no chip "Erros" e copie um bloco de logs para validar o toast não bloqueante.',
            '2. No DevLogger em tela Mobile, toque no ícone de chave inglesa para expandir as ações secundárias e recolha/expanda a barra de telemetria.'
          ],
          uiSnapshot: {
            screenTitle: 'Tela: ServerLogsTerminal & Aba Gastrofood ➔ Busca, Chips & KPIs',
            contextElements: ['🔍 Buscar logs...', 'Todos', '🔴 Erros', '🟡 Alertas'],
            targetButtonLabel: '👆 Clique Aqui: Server SSE ➔ Filtro / Copiar Logs',
            targetButtonPosition: 'Camada de diagnóstico rápido do cabeçalho do DevLogger (>_) abrindo o ServerLogsTerminal sobreposto',
            visualPreviewVariant: 'hub-account-limits'
          },
          quickAction: {
            label: 'Testar ServerLogsTerminal no Chat',
            route: '/chat'
          }
        }
      },
      {
        id: 'fix-devlogger-sticky-alerts-collapse-823',
        category: 'fixes',
        title: 'Fim da Sobreposição de Filtros, Cliques Acidentais no Cabeçalho, alert() Bloqueante e JSONs Forçados Abertos',
        description: 'Removido o onClick global de alternância em toda a extensão do cabeçalho, fixada a barra de filtros fora do scroll de logs para eliminar sobreposição sticky com o banner de análise IA, corrigido o colapso real de payloads JSON via isExpanded e substituídos todos os alert() de cópia no ServerLogsTerminal por banners/toasts não bloqueantes.',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-amber-500/20 text-amber-300 border-amber-500/30'
      }
    ]
  },
  {
    version: '8.2.2',
    date: '2026-11-15',
    summary: 'Correção de Scroll & Experiência Mobile-First no Módulo de Vouchers Corporativos e Portal B2B (Bottom Sheets, KPIs Compactos e Navegação Touch)',
    notes: [
      {
        id: 'fix-vouchers-mobile-scroll-lock-822',
        category: 'fixes',
        title: 'Desbloqueio Total da Rolagem Vertical & Navegação Mobile no Painel de Vouchers, Portal B2B e Scanner',
        description: 'Corrigido o travamento de rolagem causado pelo viewport fixo do shell principal (#root / MainLayout): todas as telas de Vouchers (/vouchers, /voucher-empresa/login, /voucher-empresa e /vouchers/scanner) agora contam com contêineres roláveis internos (h-full / h-[100dvh] overflow-y-auto overscroll-y-contain), fluxo fluido com teclado virtual no login e suporte à classe .no-scrollbar.',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-amber-500/20 text-amber-300 border-amber-500/30'
      },
      {
        id: 'imp-vouchers-mobile-ux-bottom-sheets-822',
        category: 'improvements',
        title: 'Layout Mobile-First: Botão de Menu Lateral, KPIs em 2 Colunas, Abas Deslizáveis & Bottom Sheets Roláveis',
        description: 'No celular, o cabeçalho ganhou acesso direto ao menu lateral, os cards de KPI foram compactados em grade 2x2 para revelar logo as abas, os filtros de status e navegação viraram trilhos horizontais deslizáveis com alvos táteis ergonômicos (>=44px) e todos os modais de emissão, campanhas, empresas parceiras, colaboradores e recarga foram convertidos em Bottom Sheets roláveis (max-h-[92dvh]).',
        tag: 'MELHORIA',
        badgeColor: 'bg-cyan-500/20 text-cyan-300 border-cyan-300/30',
        guide: {
          moduleGroup: 'system',
          moduleLabel: 'Vouchers Corporativos • Experiência Mobile & Bottom Sheets',
          purpose: 'Permitir gestão completa de vouchers, campanhas, empresas parceiras e portal B2B diretamente pelo celular, sem travamento de tela e com abertura confortável de todos os modais em formato Bottom Sheet.',
          whereToAccess: [
            '1. Menu Lateral (ícone ☰ no topo esquerdo no celular) ➔ Vouchers Corporativos ➔ Painel de Vouchers (/vouchers)',
            '2. Role normalmente para baixo para visualizar KPIs, abas deslizáveis, lista de vouchers e extrato',
            '3. Abra o Portal B2B (/voucher-empresa/login) ou o Terminal Caixa (/vouchers/scanner) no celular para testar a rolagem contínua e os modais'
          ],
          howToTest: [
            '1. Acesse /vouchers pelo celular (ou modo responsivo Mobile no navegador) e role até o final da lista e extrato.',
            '2. Deslize horizontalmente entre as abas (Vouchers, Empresas Parceiras, Pedidos de Crédito, Campanhas, Extrato / Ledger).',
            '3. Toque em "+ EMITIR VOUCHER / LOTE" ou "Nova Empresa" para validar o modal em formato Bottom Sheet com rolagem interna suave.'
          ],
          uiSnapshot: {
            screenTitle: 'Tela Mobile: Voucher Gestão (/vouchers) ➔ Rolagem Fluida & Abas Deslizáveis',
            contextElements: ['☰ Menu Mobile', 'Vouchers', 'Empresas Parceiras', 'Pedidos', 'Campanhas'],
            targetButtonLabel: 'Abrir Painel de Vouchers',
            targetButtonPosition: 'Tela principal de Vouchers Corporativos (/vouchers) com grade 2x2, trilho horizontal e Bottom Sheets',
            visualPreviewVariant: 'chat-header-pin'
          },
          quickAction: {
            label: 'Abrir Painel de Vouchers',
            route: '/vouchers'
          }
        }
      }
    ]
  },
  {
    version: '8.2.1',
    date: '2026-11-14',
    summary: 'Vouchers Corporativos B2B Enterprise v2 (Multi-Tenant + Portal Empresas Parceiras + Créditos Mensais/Desconto + WhatsApp Baileys + Antifraude QR/PIN)',
    notes: [
      {
        id: 'feat-vouchers-b2b-portal-and-credits-821',
        category: 'features',
        title: 'Ecossistema Completo de Vouchers Corporativos Multi-Tenant & Portal B2B Próprio',
        description: 'Nova arquitetura multi-tenant reativa à conta selecionada no menu superior: cadastre empresas parceiras com login e senha próprios (hash bcrypt no Postgres), configure créditos mensais automáticos (Renovar Teto ou Acumular), venda pacotes de créditos com desconto (% OFF e aprovação de pedidos) e permita que a empresa emita vouchers para seus colaboradores diretamente pelo Portal B2B (/voucher-empresa/login), com envio automático pelo WhatsApp da loja e Ledger/Extrato imutável.',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
        guide: {
          moduleGroup: 'system',
          moduleLabel: 'Vouchers Corporativos • Painel Gestão & Portal Parceiro B2B',
          purpose: 'Permitir que cada estabelecimento conectado emita vouchers avulsos ou gerencie empresas parceiras B2B com acesso independente, saldo mensal recorrente, compra de créditos com desconto, envio automático para o WhatsApp do colaborador e baixa antifraude no caixa.',
          whereToAccess: [
            '1. Selecione a empresa/estabelecimento desejada no seletor do topo esquerdo do menu lateral',
            '2. No menu lateral, expanda "Vouchers Corporativos" e clique em "Painel de Vouchers" (/vouchers)',
            '3. Use "+ EMITIR VOUCHER / LOTE" para vouchers individuais/campanhas ou acesse a aba "EMPRESAS" para criar parceiras com login B2B e enviar credenciais no WhatsApp'
          ],
          howToTest: [
            '1. Em "Vouchers Corporativos > Painel de Vouchers", abra a aba "EMPRESAS" e crie uma parceira definindo login/senha, plano mensal recorrente ou desconto em créditos.',
            '2. Clique em "Acesso Portal" para copiar o link /voucher-empresa/login ou enviar credenciais via WhatsApp da loja.',
            '3. Faça login no Portal B2B com o usuário/senha da empresa parceira, cadastre um colaborador e emita um voucher — confira o débito automático do saldo e o disparo pelo WhatsApp.'
          ],
          uiSnapshot: {
            screenTitle: 'Tela: Menu Lateral ➔ Vouchers Corporativos ➔ Painel de Vouchers & Empresas Parceiras',
            contextElements: ['Vouchers', 'Campanhas', 'Empresas', 'Extrato / Ledger'],
            targetButtonLabel: '👆 Clique Aqui: + EMITIR VOUCHER / LOTE ou Nova Empresa Parceira',
            targetButtonPosition: 'Cabeçalho e aba EMPRESAS do módulo Voucher Gestão (/vouchers)',
            visualPreviewVariant: 'hub-account-limits'
          },
          quickAction: {
            label: 'Abrir Painel de Vouchers Agora',
            route: '/vouchers'
          }
        }
      },
      {
        id: 'imp-vouchers-scanner-and-whatsapp-821',
        category: 'improvements',
        title: 'Terminal Caixa (PIN Antifraude, QR JWT 30s) & Motor Unificado de WhatsApp Multi-Tenant',
        description: 'O Terminal Scanner (/vouchers/scanner) e o Express Gateway agora exigem sessão do estabelecimento ou PIN numérico do caixa, validam QR JWT HMAC-SHA256 com renovação a cada 30s e executam reserva atômica contra duplo resgate; envios de WhatsApp operam exclusivamente nas caixas conectadas do próprio tenant com fallback na fila Outbox.',
        tag: 'MELHORIA',
        badgeColor: 'bg-cyan-500/20 text-cyan-300 border-cyan-300/30'
      },
      {
        id: 'fix-vouchers-security-and-isolation-821',
        category: 'fixes',
        title: 'Blindagem Multi-Tenant, Hashing bcrypt de Senhas & Correção de Status/Saldo',
        description: 'Removido armazenamento de senhas em texto puro, fechada exposição de RPCs internas para anon, corrigido fallback cruzado de empresas entre tenants, unificada lógica de voucher ativo (CRIADO/DISPONIVEL/VISUALIZADO), estorno automático em cancelamentos e controle transacional anti-race-condition (FOR UPDATE).',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-amber-500/20 text-amber-300 border-amber-500/30'
      }
    ]
  },
  {
    version: '8.2.0',
    date: '2026-11-14',
    summary: 'Calibração de Precisão da Auditoria Preventiva (Escopo Multi-Caixa + Duplicidade Física no Postgres + Janela Real 2h no Outbox)',
    notes: [
      {
        id: 'fix-preventive-multibox-dedup-820',
        category: 'fixes',
        title: 'Deduplicação Multi-Caixa (tenant_id + instance_id + phone) & Auditoria Física na Tabela contacts',
        description: 'Eliminado falso alerta na Central Preventiva e no ASTS quando o mesmo número conversa em caixas WhatsApp distintas (FoodNext, Ronaldo-Web, etc.) via chave getContactBoxPhoneKey, mantendo detecção real de duplicidade na mesma caixa e adicionando leitura direta de telefones duplicados físicos no Postgres.',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-amber-500/20 text-amber-300 border-amber-500/30'
      },
      {
        id: 'imp-preventive-outbox-window-820',
        category: 'improvements',
        title: 'Filtro Temporal Real (Últimas 2h) na Auditoria da Fila Outbox (wa_outgoing_messages)',
        description: 'A auditoria da fila de saída agora separa falhas recentes das últimas 2 horas (exibindo o last_error real e destinatário afetado) de registros expirados antigos (>2h), evitando alertas persistentes por histórico arquivado de dias anteriores.',
        tag: 'MELHORIA',
        badgeColor: 'bg-cyan-500/20 text-cyan-300 border-cyan-300/30'
      }
    ]
  },
  {
    version: '8.1.9',
    date: '2026-11-14',
    summary: 'Central de Diagnóstico Preventivo Real no DevLogger + Auditoria Multi-Camada de Banco/WhatsApp/Outbox/IA + Correções ASTS & Layout Console',
    notes: [
      {
        id: 'feat-devlogger-preventive-studio-819',
        category: 'features',
        title: 'Central de Diagnóstico Preventivo & Simulação Real no Antigravity Cockpit (DevLogger)',
        description: 'Substituição do antigo modal de 3 botões estáticos por uma central em 3 abas (Varredura Real, Suítes ASTS/E2E e Sandbox Captura) com seletor de empresa alvo para detectar falhas reais antes que afetem os clientes: Disjuntor Supabase, WebSocket Realtime, caixas offline ou desincronizadas, RBAC de atendentes órfãos, fila Outbox travada (wa_outgoing_messages), Event Loop/Listeners Baileys, Cofre Gemini AES, variável link_cardapio e erros históricos reais das últimas 2 horas em system_logs/Buffer Node.',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
        guide: {
          moduleGroup: 'system',
          moduleLabel: 'Antigravity Cockpit (DevLogger) • Ações de Teste & Diagnóstico',
          purpose: 'Rastrear e validar falhas reais em produção (Supabase, WhatsApp, Outbox, Node.js, Store e Gemini Vault) sem sujar o banco ou gerar erros falsos, permitindo antecipar correções e enviar anomalias diretamente para análise da I.A CRM.',
          whereToAccess: [
            '1. Clique no botão flutuante verde ">_" (Antigravity Cockpit) no canto inferior direito',
            '2. Na aba CONSOLE, clique em "⚡ Ações de Teste" na barra superior ou "🛡️ Varredura Preventiva Real" no centro da tela',
            '3. Escolha a empresa desejada no seletor superior (ou "Empresa Ativa") para visualizar o score e recomendações preventivas em tempo real',
            '4. Alterne entre "Varredura Real", "Suítes (ASTS/E2E)" e "Sandbox Captura" conforme a necessidade'
          ],
          howToTest: [
            '1. Abra o botão flutuante ">_" (DevLogger) e clique em "⚡ Ações de Teste".',
            '2. A varredura preventiva executa automaticamente e exibe Críticos, Alertas e OK com recomendações de antecipação.',
            '3. Teste a aba "Sandbox Captura" para disparar sondas reais ([SANDBOX-VALIDAÇÃO]) de interceptação HTTP, Promise Rejection, Buffer Node e pipeline reportError -> system_logs.'
          ],
          uiSnapshot: {
            screenTitle: 'Tela: Antigravity Cockpit (>_) ➔ Sub-barra do Console ➔ Central Preventiva',
            contextElements: ['📦 Agrupado', '🕒 Linha do Tempo', '📋 Filtro Logs', '✨ Analisar c/ IA'],
            targetButtonLabel: '👆 Clique Aqui: ⚡ Ações de Teste',
            targetButtonPosition: 'Barra de controles da aba CONSOLE no Cockpit DevLogger (canto inferior direito da tela)',
            visualPreviewVariant: 'hub-account-limits'
          },
          quickAction: {
            label: 'Abrir Painel & Testar Cockpit (>_) Agora',
            route: '/chat'
          }
        }
      },
      {
        id: 'imp-devlogger-subtoolbar-wrap-819',
        category: 'improvements',
        title: 'Layout Multi-Linha Responsivo na Sub-Barra do Console & Painel Detalhado no ASTS',
        description: 'Eliminação do corte horizontal no botão Ações de Teste e remoção da barra de rolagem lateral na aba CONSOLE (flex-wrap adaptativo Mobile-First em Bottom Sheet), além da exibição direta de erros capturados (testErrors) e console passo a passo (testLogs) dentro da aba ASTS.',
        tag: 'MELHORIA',
        badgeColor: 'bg-cyan-500/20 text-cyan-300 border-cyan-300/30'
      },
      {
        id: 'fix-asts-stale-score-and-storage-819',
        category: 'fixes',
        title: 'Correção de Score Obsoleto no ASTS, Validação DDL real, Bucket chat_media & Loop de system_logs',
        description: 'Corrigido bug de closure obsoleta no cálculo do healthScore ao final da bateria ASTS (usando rastreamento síncrono de módulos), ajustado o teste DDL para UUID válido com limpeza garantida, corrigida checagem do bucket oficial chat_media e adicionado skipPersist na hidratação de logs históricos para evitar duplicação em loop no Supabase.',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-amber-500/20 text-amber-300 border-amber-500/30'
      }
    ]
  },
  {
    version: '8.1.8',
    date: '2026-11-13',
    summary: 'Novo Submenu "Recursos" e Cabeçalho Compacto do Chat + Regra Global Inteligente de Cardápio ([LINK_CARDAPIO]) + Correção CORS & Tokens do Escudo Gemini',
    notes: [
      {
        id: 'feat-chat-header-submenu-818',
        category: 'features',
        title: 'Novo Submenu Glassmorphic "Recursos" e Popover de Dados & Vínculos no Topo do Chat',
        description: 'Reorganização completa do cabeçalho da conversa para eliminar sobreposições e poluição visual: criação do submenu "Recursos ▾" (centralizando Cardápio 30d, Hub Baileys v7 e Auditoria IA), redução de 53% no botão de Acesso Remoto e agrupamento de CNPJ/Financeiro no badge clicável "Dados & Vínculos".',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
        guide: {
          moduleGroup: 'chat-header',
          moduleLabel: 'Chat ao Vivo • Cabeçalho Superior da Conversa',
          purpose: 'Garantir leitura limpa em uma única linha sem cortar textos ou botões em qualquer resolução de tela, agrupando as ferramentas avançadas no menu elegante "Recursos ▾" e os dados cadastrais em um popover dedicado.',
          whereToAccess: [
            '1. Menu Lateral Esquerdo ➔ Conversas (/chat)',
            '2. Selecione qualquer conversa ativa na lista',
            '3. Na Barra Superior Direita da conversa, clique no botão violeta "Recursos ▾" (ou em "Dados ▾" ao lado da empresa para ver CNPJ e Financeiro)'
          ],
          howToTest: [
            '1. Abra qualquer conversa no Chat ao Vivo (/chat) e observe o cabeçalho limpo sem botões cortados à direita.',
            '2. Clique em "Recursos ▾" para acessar rapidamente o Hub Baileys v7, Auditoria IA e (quando configurado) Fixar Cardápio 30d.',
            '3. Clique no selo "Dados" na faixa abaixo do nome do contato para inspecionar ou copiar CNPJ e status financeiro.'
          ],
          uiSnapshot: {
            screenTitle: 'Tela: Chat ao Vivo (/chat) ➔ Cabeçalho Superior Refatorado',
            contextElements: ['🖥️ Remoto (Compacto)', '✅ Resolver', '👤+ Atribuir'],
            targetButtonLabel: '👆 Clique Aqui: Recursos ▾',
            targetButtonPosition: 'Barra superior direita da conversa aberta (ao lado do indicador compacto de Acesso Remoto)',
            visualPreviewVariant: 'chat-header-pin'
          },
          quickAction: {
            label: 'Ver Novo Cabeçalho no Chat',
            route: '/chat',
            chatAction: 'highlight-header'
          }
        }
      },
      {
        id: 'imp-global-cardapio-link-rule-818',
        category: 'improvements',
        title: 'Exibição e Sincronização de Cardápio Condicionadas ao Link Global ([LINK_CARDAPIO])',
        description: 'Os botões "Cardápio 30d", "Sincronizar Cardápio GastroFood", a aba "Catálogo & GastroFood" do Hub Baileys e a sincronização automática no servidor agora só são ativados quando o campo global "Link do Cardápio Digital" está preenchido nas Configurações da Empresa.',
        tag: 'MELHORIA',
        badgeColor: 'bg-cyan-500/20 text-cyan-300 border-cyan-300/30'
      },
      {
        id: 'fix-gemini-shield-cors-tokens-818',
        category: 'fixes',
        title: 'Correção de Preflight CORS no Escudo Gemini (x-chatboot-shield) & Teto de Tokens JSON',
        description: 'Liberados os cabeçalhos de integridade do Cofre Gemini no gateway Express (eliminando falsos alertas de Rede Instável na Camada 1) e ampliado o limite de geração do gemini-2.5-flash para evitar cortes de array JSON nas sugestões de resposta.',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-amber-500/20 text-amber-300 border-amber-500/30'
      }
    ]
  },
  {
    version: '8.1.7',
    date: '2026-11-13',
    summary: 'Encaminhamento Multi-Destinatário & Multi-Caixa + Sincronização Realtime Determinística de Contadores & Relatórios IA + Correção do Catálogo GastroFood no Hub Baileys',
    notes: [
      {
        id: 'feat-hub-catalog-gastrofood-817',
        category: 'features',
        title: 'Vitrine & Catálogo GastroFood por Empresa no Hub Baileys (Envio Rápido com Preço Real)',
        description: 'Carregamento unificado do cardápio ativo da empresa (cardapio_produtos por tenant_id) no Hub da Instância com conversão exata de preços em BRL, miniaturas reais e envio direto do card nativo para a conversa ativa.',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
        guide: {
          moduleGroup: 'baileys-hub-catalog',
          moduleLabel: 'Hub Baileys • Aba Catálogo & GastroFood',
          purpose: 'Permitir visualizar os produtos sincronizados do GastroFood e enviá-los como card nativo de produto diretamente na conversa do cliente, mesmo quando a vitrine inicial do aparelho está vazia.',
          whereToAccess: [
            '1. Menu Lateral Esquerdo ➔ Chat ao Vivo (/chat)',
            '2. No topo da conversa (ou em Conexões), clique no botão do Hub de Recursos Baileys',
            '3. Selecione a aba "Catálogo & GastroFood" para listar ou sincronizar os produtos'
          ],
          howToTest: [
            '1. Abra o Hub Baileys de qualquer instância da empresa na aba "Catálogo & GastroFood".',
            '2. Clique em "Atualizar Lista" e valide os produtos carregados sem erro 400 na rede.',
            '3. Clique em "Enviar" em qualquer produto para disparar o card com foto e valor real na conversa.'
          ],
          uiSnapshot: {
            screenTitle: 'Modal: Hub Baileys ➔ Aba Catálogo & GastroFood',
            contextElements: ['🛍️ Catálogo & GastroFood', '🔄 Atualizar Lista', '📦 Produtos Disponíveis para Envio Rápido'],
            targetButtonLabel: '👆 Clique Aqui: Sincronizar Cardápio GastroFood Agora',
            targetButtonPosition: 'Canto superior direito do card principal da aba Catálogo & GastroFood',
            visualPreviewVariant: 'hub-catalog-gastrofood'
          },
          quickAction: {
            label: 'Abrir Catálogo no Hub Baileys',
            route: '/chat',
            openBaileysHubTab: 'catalog'
          }
        }
      },
      {
        id: 'imp-forward-modal-multibox-817',
        category: 'improvements',
        title: 'Modal de Encaminhamento Multi-Destinatário & Seleção de Caixa Remetente',
        description: 'Aprimorado o encaminhamento de mensagens com busca instantânea no banco de contatos, filtros rápidos (Todos, Mesma Caixa, Contatos e Grupos), deduplicação canônica de telefones e escolha da caixa de disparo.',
        tag: 'MELHORIA',
        badgeColor: 'bg-cyan-500/20 text-cyan-300 border-cyan-500/30'
      },
      {
        id: 'fix-realtime-counters-ai-reports-817',
        category: 'fixes',
        title: 'Sincronização Realtime de Contadores Multi-PC & Filtro de Relatórios IA por Caixa',
        description: 'Corrigida a divergência de contagem de tickets abertos entre estações simultâneas, blindagem de TDZ na inicialização de componentes e restrição estrita dos relatórios de tickets fechados com I.A. apenas às caixas habilitadas.',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-amber-500/20 text-amber-300 border-amber-500/30'
      },
      {
        id: 'fix-cardapio-tenant-watchdog-817',
        category: 'fixes',
        title: 'Correção de Escopo Tenant em cardapio_produtos (HTTP 400) & Refinamento do EventBuffer Watchdog',
        description: 'Eliminado o erro PostgREST 42703 ao consultar produtos locais por tenant_id e suprimidos falsos alertas WARN em lotes transitórios normais de 100ms–30s do EventBuffer no motor Node.js.',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-amber-500/20 text-amber-300 border-amber-500/30'
      }
    ]
  },
  {
    version: '8.1.6',
    date: '2026-11-13',
    summary: 'Correção Definitiva de Loop de Atualização PWA Mobile + Aceleração de Carregamento (-67% no Bundle Inicial via Lazy Code-Splitting) + Índices de Alta Performance no Supabase',
    notes: [
      {
        id: 'fix-pwa-update-loop-816',
        category: 'fixes',
        title: 'Correção Definitiva do Botão "Atualizar Sistema Agora" e Modal de Atualização PWA',
        description: 'Eliminado o loop de reabertura da tela de atualização no celular e desktop: preservação do workbox-precache ativo, roteamento SPA Network-First resiliente no Service Worker, headers anti-cache em /sw.js e /version.json e fechamento imediato garantido.',
        tag: 'CORREÇÃO CRÍTICA',
        badgeColor: 'bg-amber-500/20 text-amber-300 border-amber-500/30'
      },
      {
        id: 'perf-lazy-code-splitting-816',
        category: 'improvements',
        title: 'Carregamento Inicial 67% Mais Rápido (Lazy Code-Splitting & Vendor Chunks)',
        description: 'Redução do bundle principal de 5,68 MB para 1,88 MB (469 KB gzip) com carregamento sob demanda das telas secundárias (React.lazy + auto-retry) e separação de bibliotecas pesadas (FlowBuilder, XLSX e Canvas).',
        tag: 'ALTA PERFORMANCE',
        badgeColor: 'bg-cyan-500/20 text-cyan-300 border-cyan-500/30'
      },
      {
        id: 'perf-supabase-indexes-pgrst-816',
        category: 'improvements',
        title: 'Índices Compostos de Alta Velocidade no Supabase e Blindagem PostgREST (PGRST002)',
        description: 'Aplicados índices compostos em conversas e fila de entrada de mensagens para consultas instantâneas no chat ao vivo, além de tratamento resiliente de recargas transitórias de schema cache.',
        tag: 'BANCO & ESTABILIDADE',
        badgeColor: 'bg-sky-500/20 text-sky-300 border-sky-500/30'
      },
      ...BAILEYS_18_FEATURES_NOTES
    ]
  },
  {
    version: '8.1.5',
    date: '2026-11-12',
    summary: 'Cofre Zero-Trust AES-256-GCM para Gemini API Key + Novo Estúdio de Robôs & Typebot Multi-Tenant (Com Scroll & Biblioteca Global) + Blindagem Anti-503 no Chat ao Vivo',
    notes: [
      {
        id: 'feat-gemini-vault-aes256-815',
        category: 'features',
        title: 'Cofre Criptografado AES-256-GCM & Firewall Anti-Hacker para Chave Gemini (Zero-Trust)',
        description: 'Blindagem militar para a chave de API do Google Gemini: criptografia em repouso AES-256-GCM (ENCv1:...), remoção total de chaves do bundle público e do navegador, bloqueio de bots externos e trava automática de orçamento.',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
        guide: {
          moduleGroup: 'system',
          moduleLabel: 'Configurações • Integrações de API & Cofre de IA',
          purpose: 'Impedir qualquer vazamento ou uso indevido da chave Gemini API por hackers, ocultando 100% do segredo na rede/F12 e roteando chamadas exclusivamente pelo Cofre criptografado do servidor.',
          whereToAccess: [
            '1. Menu Lateral Esquerdo ➔ Configurações ➔ Integrações (/settings/integrations)',
            '2. Role até o card "Chave de API do Google Gemini (I.A.)"',
            '3. Clique em "Testar Conexão" ou "Substituir Chave" para operar no Cofre Zero-Trust'
          ],
          howToTest: [
            '1. Acesse Configurações ➔ Integrações (/settings/integrations).',
            '2. No card "Chave de API do Google Gemini (I.A.)", clique em "Testar Conexão".',
            '3. Verifique a confirmação de latência em tempo real via Cofre Blindado sem expor a chave na aba Network (F12).'
          ],
          uiSnapshot: {
            screenTitle: 'Tela: Configurações ➔ Integrações (/settings/integrations)',
            contextElements: ['🔒 Segredo protegido (53 caracteres)', 'INÍCIO: AQ.Ab8RN •••• FIM: nMnaw', '🔄 Substituir Chave'],
            targetButtonLabel: '⚡ Testar Conexão',
            targetButtonPosition: 'Rodapé esquerdo do card "Chave de API do Google Gemini (I.A.)"',
            visualPreviewVariant: 'hub-account-limits'
          },
          quickAction: {
            label: 'Abrir Cofre Gemini em Integrações',
            route: '/settings/integrations'
          }
        }
      },
      {
        id: 'feat-typebot-multitenant-studio-815',
        category: 'features',
        title: 'Estúdio de Robôs & Fluxos Typebot Multi-Tenant com Biblioteca de Modelos e Editor Inline',
        description: 'Isolamento rigoroso de fluxos por empresa com aba dedicada "Biblioteca de Modelos" para clonagem em 1 clique, preview das etapas nos cards, edição inline no canvas e simulador interativo completo.',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
        guide: {
          moduleGroup: 'typebot-flow',
          moduleLabel: 'Configurações • Robôs & Fluxos Typebot (/settings/bots)',
          purpose: 'Permitir gerenciar e rolar livremente todos os robôs da empresa ativa sem misturar fluxos de outros clientes, além de clonar templates prontos e editar blocos direto no construtor visual.',
          whereToAccess: [
            '1. Menu Lateral Esquerdo ➔ Configurações ➔ Robôs (/settings/bots)',
            '2. Alterne entre a aba "Fluxos de Conversa (Typebot)" e "Agentes Especialistas (I.A.)"',
            '3. Use os filtros "Fluxos da Empresa" ou "Biblioteca de Modelos" e clique em "Abrir no Builder"'
          ],
          howToTest: [
            '1. Acesse Configurações ➔ Robôs (/settings/bots) e role a página livremente.',
            '2. Clique em "Biblioteca de Modelos" para clonar um modelo oficial para a empresa atual.',
            '3. Clique em "Abrir no Builder", dê duplo-clique em qualquer bloco para editar na hora e clique em "Testar Fluxo".'
          ],
          uiSnapshot: {
            screenTitle: 'Tela: Configurações ➔ Robôs (/settings/bots)',
            contextElements: ['🏢 Fluxos da Empresa', '📚 Biblioteca de Modelos', '▶️ Testar Fluxo'],
            targetButtonLabel: '✏️ Abrir no Builder',
            targetButtonPosition: 'Botão principal esmeralda no rodapé de cada card de Fluxo Typebot',
            visualPreviewVariant: 'typebot-poll'
          },
          quickAction: {
            label: 'Ir para Tela de Robôs & Typebot',
            route: '/settings/bots'
          }
        }
      },
      {
        id: 'fix-chat-503-resilience-815',
        category: 'fixes',
        title: 'Blindagem Anti-503 e Auto-Promoção de Caixa Conectada no Chat ao Vivo (Burguer Plus & Geral)',
        description: 'Persistência local instantânea das caixas de entrada da empresa, promoção automática da caixa conectada (iPhone) quando outra caixa está offline e recuperação imediata no botão Reconectar.',
        tag: 'CORREÇÃO CRÍTICA',
        badgeColor: 'bg-amber-500/20 text-amber-300 border-amber-500/30'
      },
      ...BAILEYS_18_FEATURES_NOTES
    ]
  },
  {
    version: '8.1.4',
    date: '2026-11-12',
    summary: 'Estúdio Panorâmico de 18 Novidades Baileys v7 (1.240px s/ Textos Cortados) + Roteamento Multi-Nó em Buscar Histórico (ALFA-A/PROD-C) + Autenticação Master Key em Enquetes',
    notes: [
      ...BAILEYS_18_FEATURES_NOTES,
      {
        id: 'ui-studio-1240px-814',
        category: 'improvements',
        title: 'Estúdio Panorâmico de 1.240px no Mapa Mental das 18 Novidades (Zero Textos Cortados)',
        description: 'Refatorado o modal de Novidades em layout Master-Detail de 2 colunas (5/12 lista + 7/12 painel de inspeção ao vivo), eliminando truncamentos com reticências (...) e barras de rolagem horizontais.',
        tag: 'MELHORIA UI/UX',
        badgeColor: 'bg-cyan-500/20 text-cyan-300 border-cyan-500/30'
      },
      {
        id: 'fix-sync-history-multinode-814',
        category: 'fixes',
        title: 'Roteamento Multi-Nó Automático no "Buscar Histórico" (ALFA-A e PROD-C)',
        description: 'Corrigido o erro HTTP 400 (Socket offline) ao sincronizar histórico nas caixas Ronaldo-Web e FoodNext através de roteamento direto por instância no Frontend e proxy interno forwardInternalInstanceRequest no Backend.',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-amber-500/20 text-amber-300 border-amber-500/30'
      },
      {
        id: 'fix-poll-master-apikey-814',
        category: 'fixes',
        title: 'Autenticação Master API Key em Enquetes Clicáveis e 18 Ações da Baileys v7',
        description: 'Corrigido o alerta "Invalid API Key provided for this instance" ao disparar Enquetes Nativas e recursos da Baileys v7 quando a chave individual da caixa não estava em cache local.',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-amber-500/20 text-amber-300 border-amber-500/30'
      }
    ]
  },
  {
    version: '8.1.3',
    date: '2026-11-12',
    summary: 'Mapa Mental Interativo & Guia Visual com Prints de Tela das 18 Novidades Nativas da Baileys v7 (Proposta, Onde Clicar, Como Acessar, Como Testar e Abertura em 1 Clique)',
    notes: BAILEYS_18_FEATURES_NOTES
  },
  {
    version: '8.1.2',
    date: '2026-11-11',
    summary: 'Suíte Completa de 18 Funcionalidades Nativas da Baileys v7 (Enquetes Typebot, Auto-Pin Cardápio 30d, Vídeo Redondo PTV, Visualização Única, Álbuns, Catálogo GastroFood, Carrinho Nativo e Central WhatsApp Business) + Blindagem Anti-Crash',
    notes: BAILEYS_18_FEATURES_NOTES
  },
  {
    version: '8.1.1',
    date: '2026-11-11',
    summary: 'Envio Paralelo de Mídia (Baileys + Storage), Fallback Direto de Upload no Navegador, Tratamento de Request Aborted no Multer e Otimização de I/O de Logs',
    notes: [
      {
        id: '8.1.1-1',
        category: 'improvements',
        title: 'Envio Paralelo (Promise.all) de Mídia no Socket Baileys e Supabase Storage',
        description: 'O endpoint /send-media agora dispara o buffer diretamente no socket Baileys em paralelo com o upload para o Supabase Storage, reduzindo a latência de envio de áudios, imagens e vídeos em 50% a 70%.',
        tag: 'MELHORIA',
        badgeColor: 'bg-sky-500/20 text-sky-300 border-sky-500/30'
      },
      {
        id: '8.1.1-2',
        category: 'features',
        title: 'Contingência Automática Browser ➔ Supabase Storage + Outbox para Arquivos',
        description: 'Caso o gateway Node esteja reiniciando ou haja oscilação de rede durante o envio de um arquivo no chat, o navegador faz upload direto para o bucket chat_media e enfileira em wa_outgoing_messages sem perda do anexo.',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30'
      },
      {
        id: '8.1.1-3',
        category: 'fixes',
        title: 'Tratamento Case-Insensitive de Request Aborted no Multer e Express',
        description: 'Corrigida a interceptação de uploads interrompidos pelo cliente (Error: Request aborted do Multer) para responder graciosamente sem registrar falso erro 500 no servidor.',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-rose-500/20 text-rose-300 border-rose-500/30'
      },
      {
        id: '8.1.1-4',
        category: 'improvements',
        title: 'Supressão de Logs de Polling no Morgan e Pausa em Aba Oculta no DevLogger',
        description: 'Rotas de telemetria e healthcheck deixam de poluir o stdout do container e o DevLogger pausa o polling automático quando a aba do navegador está em segundo plano.',
        tag: 'MELHORIA',
        badgeColor: 'bg-sky-500/20 text-sky-300 border-sky-500/30'
      }
    ]
  },
  {
    version: '8.1.0',
    date: '2026-11-11',
    summary: 'Auto-Reparo Ativo de WebSocket Realtime (Zero Chat Congelado), Fast-Path Direto para Envio de Mídia Sem Timeout e Varredura Integral da Fila Outbox',
    notes: [
      {
        id: '8.1.0-1',
        category: 'fixes',
        title: 'Auto-Reparo de WebSockets Zumbis e Catch-up Sync Instantâneo do Chat Aberto',
        description: 'Corrigida a verificação de saúde real dos canais Supabase Realtime (state === joined) e restaurada a sincronização automática (syncMissedMessages) das mensagens do chat aberto ao retornar do background, eliminando congelamento de tela.',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-rose-500/20 text-rose-300 border-rose-500/30'
      },
      {
        id: '8.1.0-2',
        category: 'fixes',
        title: 'Fast-Path Direto para Envio de Mídias e Timeout Estendido (60s) no Supabase Storage',
        description: 'O endpoint /send-media agora despacha imagens, áudios, vídeos e PDFs diretamente pelo socket ativo em memória sem depender de re-download, além de ampliar o timeout de upload do Storage de 12s para 60s.',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-rose-500/20 text-rose-300 border-rose-500/30'
      },
      {
        id: '8.1.0-3',
        category: 'fixes',
        title: 'Varredura Integral de Mensagens Pendentes no QueueProcessor',
        description: 'O QueueProcessor agora consulta diretamente mensagens pending em wa_outgoing_messages e acorda automaticamente instâncias em reconexão, impedindo que mensagens fiquem retidas até expirar.',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-rose-500/20 text-rose-300 border-rose-500/30'
      },
      {
        id: '8.1.0-4',
        category: 'improvements',
        title: 'Auto-Recuperação Cautelosa Pós-403 Transitório e Limpeza Proativa de ConnectingState',
        description: 'Adicionada tentativa única de auto-reparo após 45s para oscilações 403 pós-stream 503 com credenciais válidas e timer automático de limpeza de estados de conexão.',
        tag: 'MELHORIA',
        badgeColor: 'bg-sky-500/20 text-sky-300 border-sky-500/30'
      }
    ]
  },
  {
    version: '8.0.9',
    date: '2026-11-10',
    summary: 'Otimização Extrema de Performance: Zero Re-Renders em Massa no MessageBubble, Hidratação Instantânea (0ms) de Conversas, Índices Otimizados no Supabase e Cache RAM no API Gateway',
    notes: [
      {
        id: '8.0.9-1',
        category: 'improvements',
        title: 'Eliminação de Re-Renders em Massa no MessageBubble e EvolutionModal',
        description: 'Removida a assinatura reativa global de contacts dentro de cada bolha de mensagem (MessageBubble) e no EvolutionModal, impedindo que 80 a 150 bolhas re-renderizem simultaneamente a cada mensagem ou atualização de status.',
        tag: 'MELHORIA',
        badgeColor: 'bg-sky-500/20 text-sky-300 border-sky-500/30'
      },
      {
        id: '8.0.9-2',
        category: 'improvements',
        title: 'Hidratação Instantânea (0ms) de Mensagens e Queries 3.8x Mais Rápidas no Supabase',
        description: 'A abertura de conversas agora hidrata imediatamente do cache em memória mesmo quando há preview na lista, utiliza diretamente o índice primário conversation_id + timestamp e carrega a lista inicial de conversas sem bloqueio por queries secundárias.',
        tag: 'MELHORIA',
        badgeColor: 'bg-sky-500/20 text-sky-300 border-sky-500/30'
      },
      {
        id: '8.0.9-3',
        category: 'improvements',
        title: 'Cache RAM em requireTenant no API Gateway e Preservação do WebSocket Realtime',
        description: 'Adicionado cache em memória (TTL 120s) no middleware requireTenant para eliminar round-trips ao banco em chamadas /invoke e /status, além de remover listeners duplicados de foco de aba que reiniciavam o WebSocket Realtime.',
        tag: 'MELHORIA',
        badgeColor: 'bg-sky-500/20 text-sky-300 border-sky-500/30'
      },
      {
        id: '8.0.9-4',
        category: 'fixes',
        title: 'Proteção Contra Erros 404 em Instâncias Legadas ou Órfãs e Suspensão de Pollers em Background',
        description: 'Suprimidos disparos de presença e chamadas de status para instâncias inexistentes no tenant ativo (eliminando HTTP 404) e pausados os pollers de telemetria do DevLogger quando o painel está fechado.',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-amber-500/20 text-amber-300 border-amber-500/30'
      }
    ]
  },
  {
    version: '8.0.8',
    date: '2026-11-10',
    summary: 'Alta Performance na API Externa (Cache RAM de ApiKey e JID 8/9 Dígitos), Deduplicação Instantânea no EventProcessor e Refinamento do Diagnóstico DevLogger',
    notes: [
      {
        id: '8.0.8-1',
        category: 'improvements',
        title: 'Autenticação em Memória RAM (Sub-Milissegundo) e Cache Bidirecional de JID (8 e 9 Dígitos)',
        description: 'Chamadas de sistemas externos via POST /message/sendText agora resolvem a instância por ApiKey diretamente no cache RAM e indexam simultaneamente as variações de 8 e 9 dígitos (DDD >= 31), reduzindo drasticamente a latência de disparo.',
        tag: 'MELHORIA',
        badgeColor: 'bg-sky-500/20 text-sky-300 border-sky-500/30'
      },
      {
        id: '8.0.8-2',
        category: 'fixes',
        title: 'Eliminação de Duplo Enfileiramento de Mensagens e Execução Duplicada do FlowEngine',
        description: 'Corrigida a verificação do processedMessagesCache para eventos append da Baileys, tornado o log bruto wa_incoming_messages não-bloqueante e adicionado cache de 30s para configurações de IA e bots por tenant.',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-amber-500/20 text-amber-300 border-amber-500/30'
      },
      {
        id: '8.0.8-3',
        category: 'fixes',
        title: 'Blindagem de Resolução de Números para DDD >= 31 e Outbox Resiliente na API Externa',
        description: 'O fallback do resolveTargetJid e do Outbox agora prioriza 8 dígitos para DDD >= 31 sem poluir o cache em caso de timeout de rede e corrige automaticamente números digitados com 9 duplicado sem DDI 55.',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-amber-500/20 text-amber-300 border-amber-500/30'
      },
      {
        id: '8.0.8-4',
        category: 'improvements',
        title: 'Filtro Inteligente de Rotações Normais de Socket e Locks de Sucesso no DevLogger',
        description: 'Suprimidos falsos positivos de rotação normal de socket TCP (Connection Terminated) e logs informativos de aquisição de lock no gerador de relatórios de erros do DevLogger.',
        tag: 'MELHORIA',
        badgeColor: 'bg-sky-500/20 text-sky-300 border-sky-500/30'
      }
    ]
  },
  {
    version: '8.0.7',
    date: '2026-11-05',
    summary: 'Separação de Links PWA (Chat no Celular vs Totem Cozinha no Tablet), Semáforo Anti-Thundering Herd nas Reconexões Baileys e Blindagem de Conflitos Transitórios',
    notes: [
      {
        id: '8.0.7-1',
        category: 'features',
        title: 'Separação Completa de Instalação PWA: Chat no Celular vs Totem Cozinha no Tablet',
        description: 'O link principal do sistema agora instala e abre sempre o painel principal de Chat no celular (start_url: /), enquanto o link dedicado /totem-cozinha instala o PWA exclusivo da Cozinha com botão de compartilhamento/cópia rápida do link com tenant e setor.',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30'
      },
      {
        id: '8.0.7-2',
        category: 'improvements',
        title: 'Semáforo Global de Reconexão Baileys (Anti-Thundering Herd) e Escalonamento de Watchdog/Heartbeat',
        description: 'Implementado controle de concorrência global (máximo 3 inicializações simultâneas com escalonamento) no SessionManager, eliminando timeouts de 45s quando múltiplas caixas reconectam após oscilações de rede.',
        tag: 'MELHORIA',
        badgeColor: 'bg-sky-500/20 text-sky-300 border-sky-500/30'
      },
      {
        id: '8.0.7-3',
        category: 'fixes',
        title: 'Roteamento Direto por Nó Proprietário e Prevenção de Falso Logout em Conflitos de Stream',
        description: 'O envio de mensagens agora roteia diretamente para o nó proprietário ativo da caixa (Alpha ou Produção) sem aguardar timeout na fila, e oscilações Stream Errored (conflict) preservam as credenciais sem gerar falso alerta de logout.',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-amber-500/20 text-amber-300 border-amber-500/30'
      },
      {
        id: '8.0.7-4',
        category: 'fixes',
        title: 'Resiliência no BatchProcessor/Realtime, SnoozeManager e Limpeza de Push Inválido no Checklist',
        description: 'Isoladas oscilações do Supabase Realtime para nunca interromperem lotes de mensagens, tratada oscilação de timeout no SnoozeManager via CircuitBreaker e automatizada a remoção de inscrições Web Push expiradas (HTTP 400/410) no alarme do Totem.',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-amber-500/20 text-amber-300 border-amber-500/30'
      }
    ]
  },
  {
    version: '8.0.6',
    date: '2026-11-03',
    summary: 'Hotfix de Renderização ao Abrir Conversas (Importação do Ícone Bell e Ação de Troca de Canal no Banner Mobile)',
    notes: [
      {
        id: '8.0.6-1',
        category: 'fixes',
        title: 'Correção do ReferenceError (Bell is not defined) ao Clicar em Conversas',
        description: 'Adicionada a importação explícita de Bell e BellRing do pacote lucide-react em ChatDashboard.tsx e corrigida a referência de setActiveChannelFilter no banner de conversas não lidas.',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-amber-500/20 text-amber-300 border-amber-500/30'
      }
    ]
  },
  {
    version: '8.0.5',
    date: '2026-11-02',
    summary: 'Rota Exclusiva Totem Cozinha PWA (/totem-cozinha), Despertador Android em Horário Exato por Setor (Mesmo com App Fechado), Aviso Mobile de Conversas Não Lidas e Menu / sem Pastas',
    notes: [
      {
        id: '8.0.5-1',
        category: 'features',
        title: 'Rota Exclusiva e Manifesto Dedicado para Instalar o Totem Cozinha no Tablet Android (/totem-cozinha)',
        description: 'Criada a rota autônoma /totem-cozinha com manifesto PWA dedicado (Totem Cozinha), QR Code integrado e instalação em 1 clique sem exigir login administrativo do CRM.',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30'
      },
      {
        id: '8.0.5-2',
        category: 'features',
        title: 'Despertador por Setor (Cozinha) em Horário Exato Mesmo com o App Fechado no Android',
        description: 'Implementado motor de agendamento Web Push de alta prioridade (Urgency: High) e modal de alarme em tela cheia com sirene sonora, voz em português (TTS) e listagem das tarefas obrigatórias do setor.',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30'
      },
      {
        id: '8.0.5-3',
        category: 'features',
        title: 'Aviso em Tempo Real de Conversas Não Lidas no Modo Mobile / Compacto',
        description: 'Adicionado banner flutuante em tempo real e badge pulsante no botão voltar quando novas mensagens de outros contatos chegam enquanto uma conversa está aberta em tela menor.',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30'
      },
      {
        id: '8.0.5-4',
        category: 'improvements',
        title: 'Menu de Respostas Prontas (/) Focado Apenas em Respostas',
        description: 'Ocultada a listagem de pastas ao digitar / no campo de mensagem, exibindo diretamente todas as respostas prontas.',
        tag: 'MELHORIA',
        badgeColor: 'bg-blue-500/20 text-blue-300 border-blue-500/30'
      }
    ]
  },
  {
    version: '8.0.4',
    date: '2026-11-02',
    summary: 'Estabilização de Envio de Mídia por Instância, Propagação Segura de CRM (Sem Erro 409) e Resiliência do AuthQueue/Cache Signal',
    notes: [
      {
        id: '8.0.4-1',
        category: 'fixes',
        title: 'Correção de Envio, Edição e Exclusão de Mídias e Mensagens por Caixa',
        description: 'Corrigida a desestruturação do identificador estrito de instância em sendMediaFromUrl, uploadAndSendMedia, editHumanMessage e deleteHumanMessage, eliminando o TypeError ao resolver o UUID da caixa ativa.',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-amber-500/20 text-amber-300 border-amber-500/30'
      },
      {
        id: '8.0.4-2',
        category: 'fixes',
        title: 'Propagação Cross-Instance de CRM sem Conflito HTTP 409 (23505)',
        description: 'Removidos os campos de chave única (phone, whatsapp_jid, id e instance_id) no PATCH secundário de sincronização entre caixas, eliminando colisões de constraint no Supabase.',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-amber-500/20 text-amber-300 border-amber-500/30'
      },
      {
        id: '8.0.4-3',
        category: 'improvements',
        title: 'Ampliação do Cache LRU de Chaves Signal (3000 Chaves) e Resiliência da Fila de Escrita (30s)',
        description: 'Dobrada a capacidade do cache em RAM de chaves criptográficas Signal por instância, ampliado o timeout do AuthQueue para 30s e higienizados logs transitórios de reconexão 503/515.',
        tag: 'MELHORIA',
        badgeColor: 'bg-blue-500/20 text-blue-300 border-blue-500/30'
      }
    ]
  },
  {
    version: '8.0.3',
    date: '2026-11-01',
    summary: 'Atualização em Tempo Real dos Badges de Mensagens Não Lidas em Todas as Caixas da Sidebar',
    notes: [
      {
        id: '8.0.3-1',
        category: 'fixes',
        title: 'Badges em Tempo Real nas Caixas da Barra Lateral (Sem Necessidade de Clicar)',
        description: 'Corrigida a exibição e atualização instantânea do contador de novas mensagens em todas as caixas de entrada da barra lateral (ex: FoodNext) mesmo quando o atendente está navegando em outra caixa (ex: Ronaldo-Web).',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-amber-500/20 text-amber-300 border-amber-500/30'
      },
      {
        id: '8.0.3-2',
        category: 'fixes',
        title: 'Proteção Contra Sobrescrita de Unread por Eventos Secundários de Contatos',
        description: 'Impedido que atualizações genéricas da tabela contacts (que carregam unread: 0 legado) ou eventos secundários do WhatsApp apaguem o badge de não lida de conversas recém-recebidas e reabertas.',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-amber-500/20 text-amber-300 border-amber-500/30'
      }
    ]
  },
  {
    version: '8.0.2',
    date: '2026-11-01',
    summary: 'Isolamento Estrito de Caixa no Envio de Mensagens e Resolução de Contatos Multi-Caixa',
    notes: [
      {
        id: '8.0.2-1',
        category: 'fixes',
        title: 'Isolamento Estrito da Caixa Selecionada no Envio de Mensagens e Mídias',
        description: 'Corrigida a resolução de contato e instância em conversas presentes em múltiplas caixas (ex: Ronaldo-Web e Suporte X-Point), garantindo que a busca priorize o ID composto exato (contactId_instanceId) e envie 100% pela caixa selecionada.',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-amber-500/20 text-amber-300 border-amber-500/30'
      },
      {
        id: '8.0.2-2',
        category: 'fixes',
        title: 'Preservação de Instância por Caixa em Atualizações Realtime',
        description: 'Blindado o estado local de contatos compostos contra sobrescrita de instance_id quando o mesmo número interage simultaneamente com outra caixa da empresa.',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-amber-500/20 text-amber-300 border-amber-500/30'
      }
    ]
  },
  {
    version: '8.0.1',
    date: '2026-11-01',
    summary: 'Correção de Geração de Novo QR Code, Reset de Sessão do Zero e Proxy Cross-Worker de Conexão',
    notes: [
      {
        id: '8.0.1-1',
        category: 'fixes',
        title: 'Botões "Gerar Novo QR Code" e "Limpar Sessão e Resetar do Zero" no Modal de Conexão',
        description: 'Corrigido o acionamento dos botões de recuperação de handshake para enviar flags explícitas de renovação e limpeza completa de credenciais (forceNew, resetSession e forceReset), eliminando o travamento nos Passos 1/7 e 2/7.',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-amber-500/20 text-amber-300 border-amber-500/30'
      },
      {
        id: '8.0.1-2',
        category: 'fixes',
        title: 'Proxy Automático Cross-Worker nas Rotas de Conexão e Status',
        description: 'Habilitado o encaminhamento transparente entre workers (Produção <-> Alpha) nas rotas /connect, /status, /pairing-code e /disconnect, evitando erros HTTP 409 WRONG_NODE ao reconectar instâncias em nós dedicados.',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-amber-500/20 text-amber-300 border-amber-500/30'
      },
      {
        id: '8.0.1-3',
        category: 'improvements',
        title: 'Proteção contra Condição de Corrida no Polling durante a Ignição do QR Code',
        description: 'Limpeza imediata de last_error no início do handshake e janela de proteção de ignição no modal para impedir que o polling de 1.5s reexiba o erro antigo antes da emissão do novo QR Code.',
        tag: 'MELHORIA',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30'
      }
    ]
  },
  {
    version: '8.0.0',
    date: '2026-10-26',
    summary: 'Formatação Inteligente de Rich Text (Google Docs, Word e IA) ao Colar e Renderização Hierárquica no Chat e WhatsApp Real',
    notes: [
      {
        id: '8.0.0-1',
        category: 'features',
        title: 'Conversão Automática ao Colar (Google Docs, Word, Gemini e Texto Estruturado)',
        description: 'Ao colar textos formatados no campo do chat, anotações CRM ou edição de mensagens, o sistema extrai automaticamente títulos principais, subtítulos em negrito, listas e espaçamentos de parágrafos na sintaxe nativa do WhatsApp.',
        tag: 'NOVIDADE',
        badgeColor: 'bg-indigo-500/20 text-indigo-300 border-indigo-500/30'
      },
      {
        id: '8.0.0-2',
        category: 'features',
        title: 'Modo Visual Formatado Interativo no Campo de Digitação e Barra Rápida',
        description: 'Visualização rica instantânea dentro da caixa de mensagem ao colar documentos estruturados, com barra rápida (Título, Negrito, Itálico, Tachado e Lista) e alternância rápida Editar/Formatado.',
        tag: 'NOVIDADE',
        badgeColor: 'bg-indigo-500/20 text-indigo-300 border-indigo-500/30'
      },
      {
        id: '8.0.0-3',
        category: 'improvements',
        title: 'Renderização de Títulos Grandes, Subtítulos em Negrito e Parágrafos nas Bolhas do Chat',
        description: 'Aprimoramento do renderMessageText para exibir títulos principais em destaque (18px extra-negrito), subtítulos em negrito acima dos parágrafos, listas recuadas e espaçamento editorial entre blocos.',
        tag: 'MELHORIA',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30'
      }
    ]
  },
  {
    version: '7.9.9',
    date: '2026-10-26',
    summary: 'Blindagem Definitiva contra Deadlock de Mutex/Transação no Baileys e Auto-Cura Instantânea de Sockets de Envio/Recebimento',
    notes: [
      {
        id: '7.9.9-1',
        category: 'fixes',
        title: 'Eliminação de Deadlock Reentrante e Vazamento de AsyncLocalStorage em Transações Signal',
        description: 'Remoção do lock reentrante em keys.get dentro de transações ativas, encerramento estrito do contexto AsyncLocalStorage no bloco finally e timeout defensivo de 20s em txMutex e makeMutex.',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-rose-500/20 text-rose-300 border-rose-500/30'
      },
      {
        id: '7.9.9-2',
        category: 'fixes',
        title: 'Commit Assíncrono Zero-Latency na AuthQueue com Cache Negativo em Memória',
        description: 'Liberação imediata do txMutex do Baileys durante keys.set e saveCreds com persistência em background no Supabase e marcação explícita de chaves deletadas em memória.',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-rose-500/20 text-rose-300 border-rose-500/30'
      },
      {
        id: '7.9.9-3',
        category: 'improvements',
        title: 'Timeout Defensivo e Auto-Reciclagem de Socket no Fast-Path e QueueProcessor',
        description: 'Redução do defaultQueryTimeoutMs de 90s para 15s, proteção Promise.race no QueueProcessor e reciclagem automática de socket em caso de timeouts consecutivos.',
        tag: 'MELHORIA',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30'
      }
    ]
  },
  {
    version: '7.9.8',
    date: '2026-10-26',
    summary: 'Exibição Integral de Múltiplas Imagens/Mídias Consecutivas sem Ocultação Indevida e Reconciliação Estrita por ID Oficial',
    notes: [
      {
        id: '7.9.8-1',
        category: 'fixes',
        title: 'Correção da Ocultação da 2ª Imagem/Mídia ao Enviar Múltiplos Arquivos em Sequência',
        description: 'Ajuste na 2ª e 3ª camadas de desduplicação do ChatDashboard para nunca colapsar mensagens oficiais com whatsapp_id ou mediaUrl distintos mesmo quando compartilham o mesmo texto placeholder de mídia (ex: "📸 Imagem / Foto" ou "🎵 Áudio").',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-rose-500/20 text-rose-300 border-rose-500/30'
      },
      {
        id: '7.9.8-2',
        category: 'fixes',
        title: 'Precedência Estrita de ID Oficial no Realtime UPDATE e Reconciliação Otimista',
        description: 'Garantia no chatStore e no EventProcessor de que eventos de atualização e reconciliação de mensagens de saída priorizem sempre o match exato por UUID e whatsapp_message_id antes de qualquer fallback textual.',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-rose-500/20 text-rose-300 border-rose-500/30'
      }
    ]
  },
  {
    version: '7.9.7',
    date: '2026-10-26',
    summary: 'Correção de Edição/Exclusão de Mensagens com ID Nativo Baileys e Coalescência de Escrita na AuthQueue + CircuitBreaker Resiliente',
    notes: [
      {
        id: '7.9.7-1',
        category: 'fixes',
        title: 'Correção do Erro de Sintaxe UUID ao Editar ou Apagar Mensagens Recém-Enviadas',
        description: 'Tratamento inteligente do identificador de mensagens (UUID vs whatsapp_message_id nativo 3EB0...) ao editar, apagar, transcrever ou reconciliar mensagens, promovendo automaticamente o ID local otimista para o UUID oficial do banco.',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-rose-500/20 text-rose-300 border-rose-500/30'
      },
      {
        id: '7.9.7-2',
        category: 'improvements',
        title: 'Coalescência em Lote na Fila de Autenticação (AuthQueue) e Isolamento de Erros',
        description: 'Agrupamento automático (debounce de 250ms/300ms) das gravações de chaves Signal e credenciais por instância no Supabase, eliminando timeouts em cascata e mantendo a fila de escrita sempre íntegra.',
        tag: 'MELHORIA',
        badgeColor: 'bg-blue-500/20 text-blue-300 border-blue-500/30'
      },
      {
        id: '7.9.7-3',
        category: 'improvements',
        title: 'Calibragem do Disjuntor (CircuitBreaker) com Janela Deslizante no Servidor Node.js',
        description: 'Adição de janela deslizante de 20s e espera ativa de recuperação no cliente Supabase do backend para absorver oscilações de rede entre múltiplas instâncias simultâneas sem interromper operações.',
        tag: 'MELHORIA',
        badgeColor: 'bg-blue-500/20 text-blue-300 border-blue-500/30'
      }
    ]
  },
  {
    version: '7.9.6',
    date: '2026-10-22',
    summary: 'Sincronização Automática de Tenant em Caixas Standalone, Resolução Dinâmica de Tenant no Motor Baileys e Finalização Limpa de Fluxos Typebot',
    notes: [
      {
        id: '7.9.6-1',
        category: 'fixes',
        title: 'Migração Completa de Contatos, Conversas e Mensagens ao Vincular Caixa Standalone',
        description: 'Ao vincular uma instância WhatsApp criada no painel Standalone a uma empresa, todo o histórico de contatos, conversas e mensagens já sincronizado é migrado e reconciliado automaticamente para o tenant da empresa destino.',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-rose-500/20 text-rose-300 border-rose-500/30'
      },
      {
        id: '7.9.6-2',
        category: 'fixes',
        title: 'Resolução Dinâmica de Tenant em Memória no SessionManager e EventProcessor',
        description: 'Sockets Baileys já conectados em memória atualizam seu tenantId em tempo real assim que a instância é vinculada a uma empresa, garantindo que novas mensagens e o disparo de fluxos do Chatbot operem imediatamente no tenant correto sem exigir reinicialização.',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-rose-500/20 text-rose-300 border-rose-500/30'
      },
      {
        id: '7.9.6-3',
        category: 'improvements',
        title: 'Encerramento Automático de Estado BOT_ACTIVE em Fluxos Terminados com Bloco de Mensagem',
        description: 'Fluxos Typebot que encerram sua execução em blocos de envio de mensagem (sem aguardar input adicional) passam a marcar conversation_states como FINISHED imediatamente, permitindo novos atendimentos subsequentes sem bloqueio.',
        tag: 'MELHORIA',
        badgeColor: 'bg-blue-500/20 text-blue-300 border-blue-500/30'
      }
    ]
  },
  {
    version: '7.9.5',
    date: '2026-10-19',
    summary: 'Estabilização de CPU na VPS, Proteção Anti-Deadlock no Motor Baileys e Modos Dividir Tela 50/50 + Login Google no XPoint Remote',
    notes: [
      {
        id: '7.9.5-1',
        category: 'fixes',
        title: 'Prevenção de Throttling de CPU na VPS e Fim da Tempestade de Retentativas no Motor Baileys',
        description: 'Otimização do motor RAG/ONNX para evitar re-vetorizações redundantes de cardápio na CPU, adição de timeout estrito de 12s no cliente Supabase com ativação imediata do CircuitBreaker e proteção contra deadlock de mutex nas filas de chaves Signal.',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-rose-500/20 text-rose-300 border-rose-500/30'
      },
      {
        id: '7.9.5-2',
        category: 'improvements',
        title: 'Modos Compacto (100% Altura) e Dividir Tela (50%/50% Lado a Lado) no XPoint Remote',
        description: 'Refinamento visual dos modos Compacto (520px x 100vh) e Dividir Tela (50% Chat / 50% XPoint Remote lado a lado sem sobreposição), ocultação da barra flutuante fora da tela de Atendimento e remoção de ícones redundantes.',
        tag: 'MELHORIA',
        badgeColor: 'bg-blue-500/20 text-blue-300 border-blue-500/30'
      },
      {
        id: '7.9.5-3',
        category: 'features',
        title: 'Login Social com Google OAuth e Lista de E-mails Liberados no XPoint Remote',
        description: 'Autenticação com conta Google em 1 clique na tela de login principal e nova seção administrativa "Lista de E-mails Liberados (Login Google)" dentro do painel do XPoint Remote para controle de acesso da equipe.',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30'
      }
    ]
  },
  {
    version: '7.9.4',
    date: '2026-10-18',
    summary: 'Modo Tela Cheia Imersivo no XPoint Remote com Barra Superior Unificada e Retorno Rápido ao Chat',
    notes: [
      {
        id: '7.9.4-1',
        category: 'improvements',
        title: 'Abertura em Tela Cheia por Padrão (100% da Viewport) no XPoint Remote',
        description: 'O painel do XPoint Remote agora abre nativamente ocupando a tela inteira (100vw x 100vh), proporcionando máximo aproveitamento visual para a listagem de computadores, filtros e gestão por CNPJ, mantendo a opção de alternar para Dividir Tela ou Modo Compacto.',
        tag: 'MELHORIA',
        badgeColor: 'bg-blue-500/20 text-blue-300 border-blue-500/30'
      },
      {
        id: '7.9.4-2',
        category: 'features',
        title: 'Botão de Destaque "Voltar para o Chat" no Topo Esquerdo e Barra Unificada',
        description: 'Adicionado botão rápido de retorno ao chat no canto superior esquerdo (com indicação da conversa ativa e suporte à tecla ESC) integrado em uma barra superior única e enxuta que preserva a sessão remota ativa em segundo plano (Zero Reload).',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30'
      }
    ]
  },
  {
    version: '7.9.3',
    date: '2026-10-18',
    summary: 'Integração Nativa XPoint Remote (AppRemoto v1.4.8) na Gaveta Lateral com Bridge Bidirecional por CNPJ',
    notes: [
      {
        id: '7.9.3-1',
        category: 'features',
        title: 'Painel Lateral (Split-View Drawer) Persistente do XPoint Remote (v1.4.8)',
        description: 'Nova gaveta lateral acoplada à tela de atendimento e ao menu principal para acesso remoto sem recarregamento (Zero Reload) ao trocar de conversa, com controles de largura (Modo Compacto 520px, Modo Expandido 55vw e redimensionamento livre), Gestão por CNPJ e abertura em nova guia.',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30'
      },
      {
        id: '7.9.3-2',
        category: 'features',
        title: 'Bridge Bidirecional em Tempo Real por CNPJ e Vínculo Reverso em 1 Clique',
        description: 'Sincronização automática do CNPJ do contato ativo (ou empresa vinculada) via postMessage (XPOINT_REMOTE_SET_CNPJ / XPOINT_REMOTE_CNPJ_RESOLVED), exibindo no cabeçalho da conversa a quantidade de máquinas online e permitindo vincular o CNPJ ao cadastro do contato em 1 clique direto pelo XPoint Remote.',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30'
      },
      {
        id: '7.9.3-3',
        category: 'improvements',
        title: 'Monitoramento de Sessão RustDesk Ativa e Registro Automático em Nota Interna',
        description: 'Exibição de indicador visual em tempo real quando o técnico inicia uma sessão remota (XPOINT_REMOTE_SESSION_STARTED) e documentação automática do protocolo e máquina atendida em Nota Interna da conversa ao encerrar a sessão (XPOINT_REMOTE_SESSION_ENDED).',
        tag: 'MELHORIA',
        badgeColor: 'bg-blue-500/20 text-blue-300 border-blue-500/30'
      }
    ]
  },
  {
    version: '7.9.2',
    date: '2026-10-17',
    summary: 'Proteção Anti-Quebra de GUID/UUID em Links de WhatsApp (iFood/Cardápios) e Link Preview Resiliente Anti-Cloudflare',
    notes: [
      {
        id: '7.9.2-1',
        category: 'fixes',
        title: 'Blindagem Anti-Fatiamento de GUIDs/UUIDs em Links no WhatsApp Mobile (%2D RFC 3986)',
        description: 'Corrigido o problema em que o detector nativo de Chave Pix Aleatória (EVP) e números de telefone do WhatsApp Mobile (iOS/Android) separava o GUID final de links do iFood e cardápios digitais em um link separado de "Copiar Chave". Os hifens internos do GUID na URL agora são codificados via RFC 3986 (%2D), mantendo o link 100% único e clicável em qualquer aparelho.',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-rose-500/20 text-rose-300 border-rose-500/30'
      },
      {
        id: '7.9.2-2',
        category: 'improvements',
        title: 'Link Preview Resiliente com Metadados Inteligentes para Links iFood e Gastrofood',
        description: 'Adicionado fallback automático de metadados (canonical-url, matched-text, nome da loja e cidade) quando portais com proteção anti-bot (como Cloudflare no iFood) bloqueiam o scraper padrão, garantindo que a Baileys envie sempre o objeto ExtendedTextMessage completo no protocolo do WhatsApp.',
        tag: 'MELHORIA',
        badgeColor: 'bg-blue-500/20 text-blue-300 border-blue-500/30'
      },
      {
        id: '7.9.2-3',
        category: 'features',
        title: 'Normalização Unificada na IA, Typebot (FlowEngine), Outbox e Chat Web',
        description: 'Integração transparente da blindagem de URLs com GUID em todas as rotas de disparo (Agente IA, Motor de Fluxos Typebot, Fila Outbox e Atendimento Manual), com exibição amigável decodificada no painel de chat.',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30'
      }
    ]
  },
  {
    version: '7.9.1',
    date: '2026-10-16',
    summary: 'Higiene Inteligente do DevLogger, Resiliência de Outbox no Motor de Fluxos e Renovação Automática de Mídia CDN',
    notes: [
      {
        id: '7.9.1-1',
        category: 'improvements',
        title: 'Filtragem Avançada de Ruídos Transitórios e Históricos no DevLogger',
        description: 'Suprimidos avisos operacionais benignos de reconexão em background (Socket Offline transitório, Handshake WebSocket, QueueProcessor TTL e Process Safe Guard) tanto na coleta em tempo real quanto na listagem histórica do Supabase.',
        tag: 'MELHORIA',
        badgeColor: 'bg-blue-500/20 text-blue-300 border-blue-500/30'
      },
      {
        id: '7.9.1-2',
        category: 'features',
        title: 'Envio Resiliente com Outbox Automático no FlowEngine (wa_outgoing_messages)',
        description: 'Mensagens de texto e mídia disparadas por fluxos de chatbot e menus interativos agora são enfileiradas automaticamente no outbox resiliente caso o socket Baileys esteja em reconexão momentânea.',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30'
      },
      {
        id: '7.9.1-3',
        category: 'fixes',
        title: 'Renovação Automática de Credenciais CDN (mmg.whatsapp.net) e Upgrade HTTPS em Mídias',
        description: 'Adicionado refresh automático via updateMediaMessage quando o download de mídia do WhatsApp falha por expiração de URL e conversão automática de links HTTP para HTTPS no roteamento externo.',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-rose-500/20 text-rose-300 border-rose-500/30'
      }
    ]
  },
  {
    version: '7.9.0',
    date: '2026-10-16',
    summary: 'Motor Resiliente em 4 Camadas para Magia da IA, Proxy Serverless Same-Origin e Fallback Automático de Modelos Gemini',
    notes: [
      {
        id: '7.9.0-1',
        category: 'fixes',
        title: 'Correção Definitiva do Erro "Failed to fetch" nas Opções de Responder com IA (Magia da IA)',
        description: 'Substituído o transporte rígido do SDK no navegador por requisições CORS-Simple (sem preflight OPTIONS) combinadas com rotação de chaves e fallback automático entre gemini-2.5-flash e gemini-2.0-flash.',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-rose-500/20 text-rose-300 border-rose-500/30'
      },
      {
        id: '7.9.0-2',
        category: 'features',
        title: 'Proxy Serverless Same-Origin (/api/gemini) e Contingência via Backend',
        description: 'Adicionada camada serverless de mesma origem na Vercel e integração transparente com o endpoint /api/v1/knowledge/corrections/helper do motor para garantir funcionamento mesmo sob bloqueios de rede, firewall ou extensões do navegador.',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30'
      },
      {
        id: '7.9.0-3',
        category: 'improvements',
        title: 'Padronização do Assistente IA em Todo o Painel (Chat, Diagnóstico E2E e Gerador RAG)',
        description: 'Unificadas as chamadas de IA das ações Corrigir Gramática, Focar em Vendas, Encantar Cliente, Melhorar Suporte, Analisar Conversa, Responder com IA e Super Prompt RAG sob o novo motor resiliente.',
        tag: 'MELHORIA',
        badgeColor: 'bg-blue-500/20 text-blue-300 border-blue-500/30'
      }
    ]
  },
  {
    version: '7.8.9',
    date: '2026-10-15',
    summary: 'Login com Google OAuth + Vínculo Empresarial, Filtro Multi-Campos no /admin e Eliminação de Credenciais Fantasmas',
    notes: [
      {
        id: '7.8.9-1',
        category: 'features',
        title: 'Login com Google OAuth e Vínculo Inteligente para Empresas',
        description: 'Operação híbrida (login tradicional + Google 1-clique) na tela de entrada e modal inteligente para vincular contas Google a empresas existentes ou criar novas empresas automaticamente.',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30'
      },
      {
        id: '7.8.9-2',
        category: 'improvements',
        title: 'Filtro Multi-Campos Inteligente no Painel Master (/admin)',
        description: 'Busca instantânea sem acentos por Nome da Empresa, Plano, Instância WhatsApp (nome, telefone e UUID), E-mail Corporativo/Google, Grupo Econômico e Status.',
        tag: 'MELHORIA',
        badgeColor: 'bg-blue-500/20 text-blue-300 border-blue-500/30'
      },
      {
        id: '7.8.9-3',
        category: 'fixes',
        title: 'Correção do Loop 500 ao Criar Empresa e Limpeza de Credenciais Fantasmas',
        description: 'Removido PATCH síncrono massivo em messages que abria o Circuit Breaker ao criar/editar empresas e eliminados wakes de instâncias desconectadas sem aparelho pareado.',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-rose-500/20 text-rose-300 border-rose-500/30'
      }
    ]
  },
  {
    version: '7.8.8', date: '2026-10-13', summary: 'API externa por instância com credenciais e testes no painel central',
    notes: [
      { id: '7.8.8-1', category: 'features', title: 'Painel API no Gerenciador de Instâncias', description: 'Cada caixa oferece credenciais, exemplos completos e teste de texto ou mídia pela API externa, com resposta HTTP e identificador do WhatsApp.', tag: 'NOVO', badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30' },
      { id: '7.8.8-2', category: 'fixes', title: 'Exemplos e envio externo de mídia corrigidos', description: 'Os exemplos respeitam o servidor da instância e o formato do arquivo; envio aceito ou enfileirado é apresentado sem afirmar entrega.', tag: 'CORREÇÃO', badgeColor: 'bg-rose-500/20 text-rose-300 border-rose-500/30' }
    ]
  },
  {
    version: '7.8.7',
    date: '2026-10-13',
    summary: 'Recuperação da conexão após falha de autenticação',
    notes: [
      { id: '7.8.7-1', category: 'fixes', title: 'Nova tentativa após falha de autenticação', description: 'O diagnóstico atual do servidor prevalece sobre marcadores antigos de sincronização, liberando a recuperação quando a tentativa encerra.', tag: 'CORREÇÃO', badgeColor: 'bg-rose-500/20 text-rose-300 border-rose-500/30' }
    ]
  },
  {
    version: '7.8.6',
    date: '2026-10-13',
    summary: 'Conexão WhatsApp preservada durante a leitura do QR e diagnósticos por tentativa',
    notes: [
      { id: '7.8.6-1', category: 'fixes', title: 'Renovação do QR sem interromper o pareamento', description: 'O QR acompanha o prazo do WhatsApp e deixa de reiniciar a sessão automaticamente. A leitura no celular suspende a atualização do QR enquanto a autenticação termina.', tag: 'CORREÇÃO', badgeColor: 'bg-rose-500/20 text-rose-300 border-rose-500/30' },
      { id: '7.8.6-2', category: 'improvements', title: 'Respostas do Node e Baileys no diagnóstico', description: 'Logs mostram etapa, servidor, tentativa, tempo decorrido e motivo do encerramento. Socket aberto e WhatsApp autenticado aparecem como estados distintos.', tag: 'MELHORIA', badgeColor: 'bg-blue-500/20 text-blue-300 border-blue-500/30' }
    ]
  },
  {
    version: '7.8.5',
    date: '2026-10-09',
    summary: 'Plano de Contingência de Fila Outbox, TTL Estrito de 10min e Atualização Baileys v7.0.0-rc14',
    notes: [
      {
        id: '7.8.5-1',
        category: 'features',
        title: 'TTL Estrito de 10 Minutos na Fila de Saída (wa_outgoing_messages)',
        description: 'Implementado descarte automático e contingência para mensagens retidas na fila por mais de 10 minutos, impedindo loops, acúmulos e disparos tardios fora de contexto aos clientes.',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30'
      },
      {
        id: '7.8.5-2',
        category: 'fixes',
        title: 'Eliminação de Bloqueio por Mensagens Antigas e Represamento de Outbox',
        description: 'Auto-limpeza preventiva a cada 45 segundos e expurgo de mensagens zumbis. Otimização de vazão com priorização imediata e micro-delay defensivo (50ms) para operadores.',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-rose-500/20 text-rose-300 border-rose-500/30'
      },
      {
        id: '7.8.5-3',
        category: 'improvements',
        title: 'Motor Baileys v7.0.0-rc14 e Desbloqueio da Fila Offline',
        description: 'Atualização do motor WhatsApp com WA Web 2.3000.1049232487, ack sem NACK para status broadcast (PR #2779), eliminação de erro 479 em LID 1:1 (PR #2839) e captura proativa de tc-token (PR #2752).',
        tag: 'MELHORIA',
        badgeColor: 'bg-blue-500/20 text-blue-300 border-blue-500/30'
      }
    ]
  },
  {
    version: '7.8.4',
    date: '2026-10-09',
    summary: 'Eliminação da Lentidão do Servidor, Otimização de Event Loop e Terminal de Logs Resiliente',
    notes: [
      {
        id: '7.8.4-1',
        category: 'fixes',
        title: 'Throttling Sequencial de Boot e Eliminação de Congelamento de CPU',
        description: 'Implementado espaçamento sequencial de 1500ms na inicialização de instâncias em produção, erradicando picos de CPU, concorrência desordenada de WebSockets Baileys e travamentos de 4.6s no Event Loop.',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-rose-500/20 text-rose-300 border-rose-500/30'
      },
      {
        id: '7.8.4-2',
        category: 'improvements',
        title: 'Console do Servidor (Server Logs) com Alta Resiliência e SSE',
        description: 'Priorizadas as rotas /api/v1/system/logs/all e /api/v1/system/logs/stream no API Gateway com fallback no Supabase e tolerância aumentada na UI, mantendo o status ONLINE em tempo real sem falsos alarmes.',
        tag: 'MELHORIA',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30'
      },
      {
        id: '7.8.4-3',
        category: 'fixes',
        title: 'Prevenção de Timeout em Cascata e Enfileiramento Resiliente Imediato',
        description: 'Redução do timeout de envio Baileys para 8s com bypass instantâneo (<10ms) para wa_outgoing_messages, eliminando retenções de 30s a 60s em mensagens para instâncias instáveis.',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-rose-500/20 text-rose-300 border-rose-500/30'
      }
    ]
  },
  {
    version: '7.8.3',
    date: '2026-10-09',
    summary: 'Resolução Definitiva de Duplicação e Latência no Envio de Mensagens do Chat CRM e Estabilização Baileys',
    notes: [
      {
        id: '7.8.3-1',
        category: 'fixes',
        title: 'Eliminação Definitiva de Mensagens Duplicadas no Chat CRM',
        description: 'Corrigida concorrência entre o reconciliador em background e o processamento de lotes Baileys. Implementada reconciliação atômica in-place no EventProcessor e blindagem quádrupla na interface (ChatDashboard), erradicando duplicações visuais e registros sintéticos OUT_.',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-rose-500/20 text-rose-300 border-rose-500/30'
      },
      {
        id: '7.8.3-2',
        category: 'improvements',
        title: 'Estabilização de Conexão Baileys e Gestão de Sockets',
        description: 'Timeouts de envio ampliados para 15s com tolerância a oscilações transitórias de buffer, roteamento inteligente de falhas diretamente para o outbox resiliente do Supabase e supressão de ruídos de newsletters da Meta.',
        tag: 'MELHORIA',
        badgeColor: 'bg-blue-500/20 text-blue-300 border-blue-500/30'
      },
      {
        id: '7.8.3-3',
        category: 'improvements',
        title: 'Reconciliação e Idempotência Robusta no Envio de Mensagens',
        description: 'Janela de proteção do reconciliador ampliada de 10s para 60s, armazenamento explícito de messageId oficial do WhatsApp na fila de saída e verificação prévia no escopo da conversa.',
        tag: 'MELHORIA',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30'
      }
    ]
  },
  {
    version: '7.8.2',
    date: '2026-10-08',
    summary: 'Evolução do QR Code WhatsApp com Expiração Visual, Validação E2E e Deploy Integrado',
    notes: [
      {
        id: '7.8.2-1',
        category: 'features',
        title: 'Ciclo de Vida do QR Code com Expiração e Atualização Dinâmica',
        description: 'Implementado temporizador com contagem regressiva visual, auto-refresh inteligente de QR codes expirados e feedback de pareamento passo a passo com trilha de migalhas no modal de conexão.',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30'
      },
      {
        id: '7.8.2-2',
        category: 'improvements',
        title: 'Quality Gate E2E Baileys com 100% de Aprovação no Coolify',
        description: 'Bateria automatizada de 3 ciclos bidirecionais de envio e recebimento entre as instâncias FoodNext e Ronaldo-Web homologada com sucesso absoluto antes da liberação em produção.',
        tag: 'MELHORIA',
        badgeColor: 'bg-blue-500/20 text-blue-300 border-blue-500/30'
      },
      {
        id: '7.8.2-3',
        category: 'fixes',
        title: 'Estabilização de Deploy e Tolerância a Timeouts no Orquestrador',
        description: 'Aprimoramento dos scripts de telemetria e orquestração do Coolify com tratamento defensivo contra latências de rede e sincronização atômica do version.json.',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-rose-500/20 text-rose-300 border-rose-500/30'
      }
    ]
  },
  {
    version: '7.8.1',
    date: '2026-10-08',
    summary: 'Sincronização de Mídias e Vídeos do WhatsApp, DevLogger Otimizado e Tratamento de Edições',
    notes: [
      {
        id: '7.8.1-1',
        category: 'features',
        title: 'Sincronização em Tempo Real de Mídias e Vídeos com Feedback Dinâmico',
        description: 'Implementado ouvinte de eventos de UPDATE no Realtime do Supabase e suporte a atualização instantânea de mediaUrl na interface. Mensagens de mídia recentes em download exibem card animado com feedback de progresso ("Vídeo em processamento" e "Imagem em sincronização"), eliminando falsos alertas de limite excedido.',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30'
      },
      {
        id: '7.8.1-2',
        category: 'improvements',
        title: 'Upload Direto Otimizado para Fotos e Áudios (<200ms)',
        description: 'Mídias com até 6MB agora utilizam upload direto bufferizado no Supabase Storage, reduzindo o tempo de gravação em mais de 90% e eliminando a concorrência duplicada de stream no Baileys.',
        tag: 'MELHORIA',
        badgeColor: 'bg-blue-500/20 text-blue-300 border-blue-500/30'
      },
      {
        id: '7.8.1-3',
        category: 'improvements',
        title: 'DevLogger com Filtros de Ação Requerida e Migalhas',
        description: 'Filtros unificados no seletor suspenso com tags dedicadas para eventos que exigem intervenção humana (🚨 Ação Requerida) e trilhas de migalhas (📍 Migalhas), com correlação instantânea por Tenant e Instância.',
        tag: 'MELHORIA',
        badgeColor: 'bg-cyan-500/20 text-cyan-300 border-cyan-500/30'
      },
      {
        id: '7.8.1-4',
        category: 'fixes',
        title: 'Tratamento Defensivo na Edição de Mensagens Otimistas',
        description: 'Bloqueio preventivo de exceções não tratadas no Baileys ao editar mensagens ainda pendentes no outbox (EDGE_...), com atualização idempotente segura no chatStore e banco de dados.',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-rose-500/20 text-rose-300 border-rose-500/30'
      }
    ]
  },
  {
    version: '7.8.0',
    date: '2026-10-08',
    summary: 'Nova Experiência de Pareamento QR Code: Temporizador Ativo com Auto-Renovação, Trilha Interativa ao Vivo e Retorno Assertivo VIP',
    notes: [
      {
        id: '7.8.0-1',
        category: 'features',
        title: 'Temporizador de QR Code (30s) e Auto-Renovação Inteligente',
        description: 'Adicionada contagem regressiva animada de 30 segundos com barra de progresso em tempo real e auto-renovação antes da expiração. Elimina o erro do WhatsApp "Não foi possível conectar o dispositivo" por leitura de códigos expirados.',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30'
      },
      {
        id: '7.8.0-2',
        category: 'improvements',
        title: 'Trilha de Migalhas Interativa em Tempo Real (Passos 5/7 e 6/7)',
        description: 'Integração bidirecional entre o socket do Baileys, o servidor Node.js e a interface: ao escanear o QR no celular, o sistema detecta imediatamente a leitura ("📲 Celular detectado! Escaneamento realizado com sucesso") e a sincronização criptográfica de chaves Noise ("🔐 Sincronizando chaves e credenciais").',
        tag: 'MELHORIA',
        badgeColor: 'bg-blue-500/20 text-blue-300 border-blue-500/30'
      },
      {
        id: '7.8.0-3',
        category: 'improvements',
        title: 'Retorno Assertivo e Celebratório VIP de Conexão',
        description: 'Substituição da tela de espera estática por um cartão assertivo de confirmação que exibe o número de telefone conectado, crachá oficial da instância, status online pulsante e aviso sonoro de sucesso antes de fechar o modal com transição suave.',
        tag: 'MELHORIA',
        badgeColor: 'bg-cyan-500/20 text-cyan-300 border-cyan-500/30'
      },
      {
        id: '7.8.0-4',
        category: 'fixes',
        title: 'Correção de Handshake de Pareamento (Código 515 restartRequired)',
        description: 'O SessionManager agora identifica sessões recém-pareadas e executa reinicialização relâmpago de 1.2s após o evento 515 da Baileys, impedindo que o WhatsApp no aparelho móvel caia por timeout de handshake.',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-rose-500/20 text-rose-300 border-rose-500/30'
      }
    ]
  },
  {
    version: '7.7.9',
    date: '2026-10-08',
    summary: 'Eliminação Definitiva do "Conectando" Infinito e Liberação Imediata de Reconexão de Canais',
    notes: [
      {
        id: '7.7.9-1',
        category: 'fixes',
        title: 'Fim do Estado "Conectando" Infinito (Watchdog e Timeout)',
        description: 'Implementado watchdog de segurança no servidor Node.js que detecta instâncias presas em "conectando" ou "reconnecting" há mais de 30s sem socket ativo e migra automaticamente para "disconnected", garantindo a regra "ou está conectada, ou não está".',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-rose-500/20 text-rose-300 border-rose-500/30'
      },
      {
        id: '7.7.9-2',
        category: 'features',
        title: 'Reconexão Imediata Clicável na Sidebar e Dashboards',
        description: 'As badges de "offline ↺" e "conectando ↺" na lista de conversas agora são botões clicáveis com atalho direto de QR Code, permitindo ao operador reconectar qualquer canal instantaneamente sem bloqueios de interface.',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30'
      },
      {
        id: '7.7.9-3',
        category: 'improvements',
        title: 'Limpeza e Reset de Credenciais ao Reconectar',
        description: 'O endpoint /instances/:id/connect agora descarta credenciais expiradas e reseta o pareamento ao receber solicitações de reconexão de canais inativos, gerando o QR Code imediatamente em vez de manter a sessão em loop de erro 408.',
        tag: 'MELHORIA',
        badgeColor: 'bg-blue-500/20 text-blue-300 border-blue-500/30'
      },
      {
        id: '7.7.9-4',
        category: 'improvements',
        title: 'Botão de Escape para Forçar Novo QR Code no Modal',
        description: 'Adicionada ação de contingência "Forçar Novo QR Code / Resetar Conexão" no modal de pareamento, eliminando telas travadas em "Comunicando..." e assegurando autonomia total ao usuário.',
        tag: 'MELHORIA',
        badgeColor: 'bg-cyan-500/20 text-cyan-300 border-cyan-500/30'
      }
    ]
  },
  {
    version: '7.7.8',
    date: '2026-10-08',
    summary: 'Recepção Instantânea e Fluida de Recibos de Entrega do WhatsApp (Broadcast Realtime de Baixa Latência)',
    notes: [
      {
        id: '7.7.8-1',
        category: 'improvements',
        title: 'Sincronização Instantânea via Broadcast Realtime (<30ms)',
        description: 'O frontend agora se inscreve diretamente no canal de broadcast tenant:{tenantId}:inbox, eliminando qualquer atraso na transição do reloginho para os checks de enviado (✓) e entregue (✓✓).',
        tag: 'MELHORIA',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30'
      },
      {
        id: '7.7.8-2',
        category: 'fixes',
        title: 'Emissão Imediata no QueueProcessor de Outbox',
        description: 'Notificação instantânea em tempo real via publishInboxEvent disparada ao despachar mensagens da fila, reconciliando o mock ID com o ID oficial do WhatsApp e entregando feedback visual imediato ao operador.',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-rose-500/20 text-rose-300 border-rose-500/30'
      },
      {
        id: '7.7.8-3',
        category: 'improvements',
        title: 'Reconciliação e Resiliência Ativa de Status',
        description: 'Tratamento de fallback e verificação assíncrona inteligente agendada para 2.5s após o envio, prevenindo travamento do reloginho mesmo em momentos de oscilação transitória de conexão.',
        tag: 'MELHORIA',
        badgeColor: 'bg-blue-500/20 text-blue-300 border-blue-500/30'
      },
      {
        id: '7.7.8-4',
        category: 'fixes',
        title: 'Refinamento do Ícone de Status na Bolha de Mensagens',
        description: 'O ícone de relógio pulsante agora é restrito estritamente a mensagens em estado pendente, garantindo a exibição imediata dos checks de entrega assim que a confirmação for recebida.',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-amber-500/20 text-amber-300 border-amber-500/30'
      }
    ]
  },
  {
    version: '7.7.7',
    date: '2026-10-08',
    summary: 'Estabilidade Crítica no Envio Baileys, Timeout Inteligente, Diagnóstico Detalhado e Fila Resiliente de Outbox',
    notes: [
      {
        id: '7.7.7-1',
        category: 'fixes',
        title: 'Throttling e Limite de AutoHealing no Backend Node.js',
        description: 'Implementado controle estrito de no máximo 2 reconexões por ciclo e quarentena de 15 minutos (regra de 3 strikes) para instâncias sem lease, eliminando a sobrecarga de ECONNRESET e disjuntor aberto no Supabase.',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-rose-500/20 text-rose-300 border-rose-500/30'
      },
      {
        id: '7.7.7-2',
        category: 'improvements',
        title: 'Timeout Inteligente de 12s com AbortController',
        description: 'A requisição direta via HTTP para o motor Baileys agora possui limite estrito de 12 segundos, impedindo travamento indefinido da tela e do relógio de envio na interface do operador.',
        tag: 'MELHORIA',
        badgeColor: 'bg-indigo-500/20 text-indigo-300 border-indigo-500/30'
      },
      {
        id: '7.7.7-3',
        category: 'features',
        title: 'Fallback Resiliente Automático via Outbox Queue',
        description: 'Em caso de lentidão, oscilação de rede ou queda da VPS, a mensagem agora é salva diretamente na fila wa_outgoing_messages do Supabase com status pendente, garantindo entrega posterior sem perda de texto.',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30'
      },
      {
        id: '7.7.7-4',
        category: 'improvements',
        title: 'Banner de Diagnóstico Técnico e Ações Rápidas',
        description: 'Banner de erro redesenhado com tempo decorrido em segundos, classificação da falha, botão para inspecionar diagnóstico técnico detalhado e atalho para gravação forçada na fila do banco.',
        tag: 'MELHORIA',
        badgeColor: 'bg-indigo-500/20 text-indigo-300 border-indigo-500/30'
      }
    ]
  },
  {
    version: '7.7.6',
    date: '2026-10-07',
    summary: 'Opção de Pausar Fluxos, Governança de Robôs de IA e Compatibilidade Completa de Mídias e Pagamento no WhatsApp',
    notes: [
      {
        id: '7.7.6-1',
        category: 'features',
        title: 'Opção Direta de Pausar e Ativar Fluxos',
        description: 'Adicionada a opção Pausar Fluxo tanto no menu dropdown (3 pontinhos) quanto no badge clicável do card e no topo do FlowBuilder, permitindo suspender ou reativar o atendimento com 1 clique.',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30'
      },
      {
        id: '7.7.6-2',
        category: 'fixes',
        title: 'Correção na Exclusão em Cascata de Fluxos',
        description: 'Corrigido bloqueio por chave estrangeira em conversation_states que impedia a exclusão real no Supabase, fazendo o fluxo retornar ao atualizar a página.',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-rose-500/20 text-rose-300 border-rose-500/30'
      },
      {
        id: '7.7.6-3',
        category: 'improvements',
        title: 'Governança Inteligente entre FlowEngine e Robôs de IA',
        description: 'Novos fluxos agora são criados sempre pausados (como Rascunho) com aviso preventivo ao ativar, impedindo a sobreposição acidental dos Robôs de IA da empresa.',
        tag: 'MELHORIA',
        badgeColor: 'bg-indigo-500/20 text-indigo-300 border-indigo-500/30'
      },
      {
        id: '7.7.6-4',
        category: 'features',
        title: 'Suporte a Imagens, Vídeos, Áudio (Voz PTT), PDF e Pix (WhatsApp Baileys)',
        description: 'Integração completa no backend com a API Baileys para despacho de mídias ricas, simulação de presença digitando..., botões, cards e chave Copia e Cola Pix.',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30'
      }
    ]
  },
  {
    version: '7.7.5',
    date: '2026-10-06',
    summary: 'Estabilização da tela de conversas (/chat), eliminação de TDZ no React e Guardrail Automatizado de Build',
    notes: [
      {
        id: '7.7.5-1',
        category: 'fixes',
        title: 'Correção de Renderização da Tela de Conversas (TDZ React)',
        description: 'Corrigida ordem lexical de inicialização de tenantInstances e variáveis reativas no ChatDashboard, eliminando a tela vermelha e o erro ReferenceError (Cannot access Bt before initialization) ao abrir ou trocar conversas.',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-rose-500/20 text-rose-300 border-rose-500/30'
      },
      {
        id: '7.7.5-2',
        category: 'improvements',
        title: 'Guardrail Pré-Build de Prevenção a TDZ e Scope Leak',
        description: 'Implementado script check-tdz.cjs integrado ao comando de build que inspeciona a AST do TypeScript impedindo que qualquer variável seja acessada em hooks ou dependências antes de sua declaração.',
        tag: 'MELHORIA',
        badgeColor: 'bg-indigo-500/20 text-indigo-300 border-indigo-500/30'
      },
      {
        id: '7.7.5-3',
        category: 'features',
        title: 'Simulador Interativo e Suporte a Blocos no FlowBuilder',
        description: 'Aprimoramentos visuais no construtor de fluxos com suporte completo a nós de condição, jump, webhook, espera e templates prontos.',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30'
      }
    ]
  },
  {
    version: '7.7.4',
    date: '2026-10-06',
    summary: 'Clonagem Oficial do Fluxo Hbi Pizza (Typebot), Canvas Fullscreen e 1-Clique no FlowManager',
    notes: [
      {
        id: '7.7.4-1',
        category: 'features',
        title: 'Clonagem Fiel do Modelo Hbi Pizza & Restaurante',
        description: 'Implementada arquitetura oficial de 9 grupos idêntica à do Typebot: Sessão com condicionais de roteamento, Início Normal com variáveis dinâmicas, fallback de erro com repetição, horários, localização com Google Maps, atendimento humano via webhook e links de cardápio digital com pedidos online.',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30'
      },
      {
        id: '7.7.4-2',
        category: 'features',
        title: 'Botão 1-Clique no FlowManager para o Modelo Oficial',
        description: 'Adicionado botão de destaque "Modelo Hbi Pizza Oficial" no gerenciador de fluxos, permitindo abrir imediatamente ou instanciar uma cópia idêntica no tenant em uso.',
        tag: 'NOVIDADE',
        badgeColor: 'bg-amber-500/20 text-amber-300 border-amber-500/30'
      },
      {
        id: '7.7.4-3',
        category: 'improvements',
        title: 'FlowBuilder Fullscreen e Experiência Imersiva Typebot',
        description: 'Desacoplada a rota /flows/:id/edit da sidebar de conversas do sistema, permitindo que o construtor visual ocupe 100% da tela com abas superiores, busca na toolbox com cadeado e botões flutuantes.',
        tag: 'MELHORIA',
        badgeColor: 'bg-indigo-500/20 text-indigo-300 border-indigo-500/30'
      },
      {
        id: '7.7.4-4',
        category: 'improvements',
        title: 'Badges Laranja de Variáveis e Blocos Jump Estilizados',
        description: 'Detecção e renderização em tempo real de tags como {{pushName}}, {{cardapio}}, {{saudacao}}, {{GoogleMaps}} e {{HoraFuncionamento}} com pílulas alaranjadas e blocos jump estilizados no padrão Typebot.',
        tag: 'MELHORIA',
        badgeColor: 'bg-cyan-500/20 text-cyan-300 border-cyan-500/30'
      },
      {
        id: '7.7.4-5',
        category: 'fixes',
        title: 'Correção de Políticas RLS no Supabase (Erro 42501)',
        description: 'Ajustadas as políticas de segurança das tabelas flows e flow_versions para permitir criação, clonagem e consulta perfeitas sem bloqueios de autorização.',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-rose-500/20 text-rose-300 border-rose-500/30'
      }
    ]
  },
  {
    version: '7.7.3',
    date: '2026-10-06',
    summary: 'Automação Dual em Robôs: Fluxos Estilo Typebot sem I.A. e Suporte a Subfluxos Modulares',
    notes: [
      {
        id: '7.7.3-1',
        category: 'features',
        title: 'Master Switcher na Tela de Robôs: I.A. vs Fluxos Typebot',
        description: 'Implementado seletor mestre no cabeçalho de Robôs separando de forma clara e isolada os Robôs com I.A. (Gemini / RAG) dos Fluxos de Automação Visual (Estilo Typebot sem I.A.), sem conflitos operacionais.',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30'
      },
      {
        id: '7.7.3-2',
        category: 'features',
        title: 'Painel Gerenciador de Fluxos de Automação (Typebot)',
        description: 'Criado painel completo com métricas operacionais (0 Tokens de IA), status ativo/rascunho, atalhos para construtor visual, teste via simulador, clonagem e importação direta de arquivos .json do Typebot.',
        tag: 'NOVIDADE',
        badgeColor: 'bg-indigo-500/20 text-indigo-300 border-indigo-500/30'
      },
      {
        id: '7.7.3-3',
        category: 'features',
        title: 'Modularidade: Um Fluxo Chamando Outro (Subfluxos)',
        description: 'Adicionado suporte nativo no FlowBuilder e no Simulador para blocos do tipo Chamar Outro Fluxo (Subfluxo), permitindo encadear fluxos independentes de forma modular e escalável.',
        tag: 'NOVIDADE',
        badgeColor: 'bg-purple-500/20 text-purple-300 border-purple-500/30'
      },
      {
        id: '7.7.3-4',
        category: 'improvements',
        title: 'Otimização de Limite de Cache do Service Worker (PWA)',
        description: 'Expandido o limite de precache no Vite PWA para 8MB, garantindo compilações e atualizações estáveis sem avisos de assets excedentes.',
        tag: 'MELHORIA',
        badgeColor: 'bg-cyan-500/20 text-cyan-300 border-cyan-500/30'
      }
    ]
  },
  {
    version: '7.7.2',
    date: '2026-10-06',
    summary: 'Correção Imediata do Import de useCallback no ChatDashboard',
    notes: [
      {
        id: '7.7.2-1',
        category: 'fixes',
        title: 'Correção do Import de useCallback no ChatDashboard',
        description: 'Resolvido o ReferenceError que impedia a renderização do ChatDashboard devido à ausência do import de useCallback na desestruturação do React.',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-rose-500/20 text-rose-300 border-rose-500/30'
      }
    ]
  },
  {
    version: '7.7.1',
    date: '2026-10-06',
    summary: 'Estabilização do Modo Ticket: Persistência do Histórico Anterior sem Fechamento Automático',
    notes: [
      {
        id: '7.7.1-1',
        category: 'fixes',
        title: 'Fim do Fechamento Involuntário de Mensagens Anteriores no Modo Ticket',
        description: 'Eliminado o efeito colateral no ChatDashboard que forçava o filtro para "today" a cada sincronização ou ciclo de polling de contatos a cada 40-50s. Agora o filtro só é alterado quando o operador realmente alternar a chave do Modo Ticket.',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-rose-500/20 text-rose-300 border-rose-500/30'
      },
      {
        id: '7.7.1-2',
        category: 'improvements',
        title: 'Persistência do Histórico Expandido por Conversa até a Resolução',
        description: 'Implementado rastreador por chat que memoriza quais conversas tiveram o histórico expandido ("Ver Anteriores"), mantendo as mensagens abertas e sem interrupção de áudios até que a conversa seja resolvida ou encerrada.',
        tag: 'MELHORIA',
        badgeColor: 'bg-indigo-500/20 text-indigo-300 border-indigo-500/30'
      },
      {
        id: '7.7.1-3',
        category: 'improvements',
        title: 'Acesso Rápido ao Controle do Histórico no Separador de Hoje',
        description: 'O botão de alternância do Modo Ticket agora também é exibido no divisor de data de HOJE quando todo o histórico estiver visível, facilitando o recolhimento sem a necessidade de rolar até o topo da conversa.',
        tag: 'MELHORIA',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30'
      }
    ]
  },
  {
    version: '7.7.0',
    date: '2026-10-05',
    summary: 'Correção de Reconciliação Otimista e Exibição Sequencial Fluida de Múltiplos Arquivos e Mensagens no Chat',
    notes: [
      {
        id: '7.7.0-1',
        category: 'fixes',
        title: 'Eliminação de Sobrescrita de Arquivos no Envio Múltiplo',
        description: 'Correção crítica no addMessageLocally do chatStore que considerava novas mensagens otimistas de documentos como confirmações, fazendo com que arquivos subsequentes (ex: propostas) substituíssem visualmente os cards de arquivos anteriores no feed.',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-rose-500/20 text-rose-300 border-rose-500/30'
      },
      {
        id: '7.7.0-2',
        category: 'fixes',
        title: 'Blindagem da Janela de Reconciliação e Mensagens Confirmadas',
        description: 'Removida a condição que permitia que mensagens confirmadas do banco fossem sobrescritas por novas mensagens em até 45s. Apenas mensagens de fato pendentes/otimistas podem ser reconciliadas por correspondência de URL ou nome do arquivo.',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-rose-500/20 text-rose-300 border-rose-500/30'
      },
      {
        id: '7.7.0-3',
        category: 'improvements',
        title: 'Fim do Descarte Arbitrário de Mensagens Rápidas e Desduplicação Inteligente',
        description: 'Eliminado o descarte de 35s por texto idêntico que causava atraso ou sumiço temporário de mensagens legítimas repetidas (ex: "ok", "sim"). Refinamento na 2ª e 3ª camada de renderização do ChatDashboard para preservar arquivos e mensagens consecutivas com segurança.',
        tag: 'MELHORIA',
        badgeColor: 'bg-indigo-500/20 text-indigo-300 border-indigo-500/30'
      }
    ]
  },
  {
    version: '7.6.9',
    date: '2026-10-04',
    summary: 'Compatibilidade Plena com Chaves Oficiais Google Formatos AQ. e AIza, Fallback Mestre Resiliente e Estabilização do Criador Multimodal de Cards',
    notes: [
      {
        id: '7.6.9-1',
        category: 'fixes',
        title: 'Suporte Nativo a Chaves Google Formato AQ. e AIza no Gemini Service',
        description: 'Correção no validador de chaves do Gemini que bloqueava chaves oficiais iniciadas por "AQ." (padrão Google Cloud / Vertex AI e chaves de contingência mestre), eliminando o alerta "Chave de API do Gemini não configurada".',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-rose-500/20 text-rose-300 border-rose-500/30'
      },
      {
        id: '7.6.9-2',
        category: 'improvements',
        title: 'Resiliência com Auto-Contingência na Geração Multimodal do Kanban',
        description: 'Implementado mecanismo de auto-recuperação transparente na geração de planos com IA: em caso de falha de autenticação ou expiração da chave ativa, o sistema aciona automaticamente a contingência sem interrupção para o usuário.',
        tag: 'MELHORIA',
        badgeColor: 'bg-indigo-500/20 text-indigo-300 border-indigo-500/30'
      },
      {
        id: '7.6.9-3',
        category: 'improvements',
        title: 'Refinamento das Telas de Credenciais e Testes de Conexão',
        description: 'Ajustes nos painéis de Configurações da Empresa e Auditoria de Chaves para refletir o reconhecimento dos padrões AIzaSy... e AQ.... com validação em tempo real.',
        tag: 'MELHORIA',
        badgeColor: 'bg-indigo-500/20 text-indigo-300 border-indigo-500/30'
      }
    ]
  },
  {
    version: '7.6.8',
    date: '2026-10-04',
    summary: 'Integração Completa do Framework Superpowers (15 Skills) ao Criador Multimodal de Cards com IA do Kanban, Catálogo Visual Interativo e Protocolo de Execução Técnica na Fila Dev',
    notes: [
      {
        id: '7.6.8-1',
        category: 'features',
        title: 'Diagnóstico e Ativação de Skills do Superpowers via IA Multimodal',
        description: 'O Gemini 2.5 analisa agora todas as entradas do Kanban (áudio gravado por voz, texto descritivo, prints de tela e vídeos de demonstração) e seleciona de 1 a 4 skills do Superpowers ideais para guiar a solução (ex: systematic-debugging, test-driven-development, verification-before-completion).',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30'
      },
      {
        id: '7.6.8-2',
        category: 'features',
        title: 'Catálogo Visual Interativo de Skills no Modal Multimodal',
        description: 'Novo painel dinâmico no modal do Kanban exibindo badges das skills selecionadas, botão interativo para adicionar/remover habilidades do catálogo oficial de 15 skills e a Justificativa Técnica da IA.',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30'
      },
      {
        id: '7.6.8-3',
        category: 'improvements',
        title: 'Protocolo de Execução de Skills Injetado nas Notas do Card',
        description: 'Os cards gerados armazenam no campo de notas a seção estruturada com comandos @skill:id e critérios práticos para que desenvolvedores e IAs da Fila Dev executem com qualidade sênior.',
        tag: 'MELHORIA',
        badgeColor: 'bg-indigo-500/20 text-indigo-300 border-indigo-500/30'
      },
      {
        id: '7.6.8-4',
        category: 'improvements',
        title: 'Extração Automática de Skills Recomendadas na Fila Dev',
        description: 'O script get_dev_queue.cjs agora extrai o array recommended_skills de cada card, integrando a esteira autônoma às diretrizes mandatórias do framework Superpowers.',
        tag: 'MELHORIA',
        badgeColor: 'bg-indigo-500/20 text-indigo-300 border-indigo-500/30'
      }
    ]
  },
  {
    version: '7.6.7',
    date: '2026-10-04',
    summary: 'Correção de Visibilidade do Feed Geral ao Selecionar Todas as Caixas, Empty State Educativo para Minhas Conversas e Redimensionamento Perfeito do Popover de Caixas no Desktop',
    notes: [
      {
        id: '7.6.7-1',
        category: 'fixes',
        title: 'Restauração do Feed Geral ao Clicar em "Todas as Caixas"',
        description: 'Ao selecionar a opção "Todas as Caixas" no seletor rápido ou no menu de canais, o sistema agora reseta automaticamente o filtro de atendente para o feed global (filterType: all), exibindo todas as conversas sem travamentos.',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-rose-500/20 text-rose-300 border-rose-500/30'
      },
      {
        id: '7.6.7-2',
        category: 'features',
        title: 'Empty State Educativo com Ação Rápida em "Minhas Conversas"',
        description: 'Quando o atendente estiver com o filtro "Minhas conversas" ativo mas não possuir mensagens direcionadas a ele, a tela agora exibe uma mensagem acolhedora com o botão direto "[Ver Todas as Conversas]" para alternar o feed em 1 clique.',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30'
      },
      {
        id: '7.6.7-3',
        category: 'fixes',
        title: 'Redimensionamento Perfeito do Popover de Caixas no Desktop (Zero Cortes)',
        description: 'O dropdown de caixas de entrada na versão desktop foi recalculado para maxWidth: 300px, ficando 100% contido dentro da coluna de 320px, garantindo que switches, tags de status e o botão "Concluir" nunca mais sejam cortados pela metade.',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-rose-500/20 text-rose-300 border-rose-500/30'
      },
      {
        id: '7.6.7-4',
        category: 'improvements',
        title: 'Transparência no Botão de Caixa da Barra Superior',
        description: 'Quando o filtro de atendente estiver ativo, o botão superior reflete o estado real exibindo "Todas as Caixas (Minhas)", eliminando ambiguidades entre filtros de caixa e filtros de operador.',
        tag: 'MELHORIA',
        badgeColor: 'bg-indigo-500/20 text-indigo-300 border-indigo-500/30'
      }
    ]
  },
  {
    version: '7.6.6',
    date: '2026-10-04',
    summary: 'Refatoração Responsiva Mobile-First do Painel de Caixas de Entrada (Bottom Sheet), Otimização da Barra de Tickets e Eliminação de Cortes em Dispositivos Móveis',
    notes: [
      {
        id: '7.6.6-1',
        category: 'features',
        title: 'Seletor de Caixas de Entrada Adaptativo (Mobile Bottom Sheet & Desktop Popover)',
        description: 'Em smartphones e telas compactas, o seletor de caixas agora abre como um Bottom Sheet Modal nativo com backdrop blur, puxador ergonômico, espaçamento generoso e botão de submissão full-width de 48px com feedback tátil.',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30'
      },
      {
        id: '7.6.6-2',
        category: 'improvements',
        title: 'Ergonomia & Respiro Visual dos Controles Rápidos',
        description: 'Redistribuição flexível da barra de ferramentas rápida (Tickets e Caixas de Entrada) com proporção equilibrada e padding responsivo, impedindo truncamento do rótulo de tickets para "Tick...".',
        tag: 'MELHORIA',
        badgeColor: 'bg-indigo-500/20 text-indigo-300 border-indigo-500/30'
      },
      {
        id: '7.6.6-3',
        category: 'fixes',
        title: 'Eliminação Completa de Cortes e Overflow Lateral no Mobile',
        description: 'Correção de transbordamento horizontal de switches, tags de conexão "Online" e do botão "Concluir", garantindo que 100% dos elementos estejam visíveis e operáveis em qualquer celular ou tablet.',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-rose-500/20 text-rose-300 border-rose-500/30'
      },
      {
        id: '7.6.6-4',
        category: 'improvements',
        title: 'Badge de Ambiente Responsivo no Topo da Sidebar',
        description: 'Badge de servidor otimizado para exibir "PROD/ALF" em telas móveis e "PRODUÇÃO/ALFA" no desktop, evitando espremedura dos botões de nova conversa, IA, tema e menu lateral.',
        tag: 'MELHORIA',
        badgeColor: 'bg-indigo-500/20 text-indigo-300 border-indigo-500/30'
      }
    ]
  },
  {
    version: '7.6.5',
    date: '2026-10-04',
    summary: 'Player de Áudio Premium Glassmorphism com Transcrição IA, Gravação Otimizada com Codecs Nativos, Blindagem de CircuitBreaker e Eliminação de Erros 400 Bad Request no Supabase',
    notes: [
      {
        id: '7.6.5-1',
        category: 'features',
        title: 'Player de Áudio Premium Glassmorphism & Transcrição IA',
        description: 'Novo componente AudioPlayerBubble com controles táteis (botão play/pause circular 40px+, barra de progresso suave, velocidades 1x/1.5x/2x, formatação de tempo e transcrição por IA integrada com botão de cópia rápida).',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30'
      },
      {
        id: '7.6.5-2',
        category: 'improvements',
        title: 'Gravação de Áudio de Alta Fidelidade (Echo Cancellation & Codecs Nativos)',
        description: 'Gravação web refatorada com cancelamento de eco, supressão de ruído e ganho automático, suporte dinâmico a codecs WebM/OGG Opus e timeslice incremental de 250ms, eliminando truncamento de final de áudio no mobile.',
        tag: 'MELHORIA',
        badgeColor: 'bg-indigo-500/20 text-indigo-300 border-indigo-500/30'
      },
      {
        id: '7.6.5-3',
        category: 'fixes',
        title: 'Eliminação de Erros 400 Bad Request no Supabase PostgREST',
        description: 'Sanitização estrita com validação Regex de UUID em consultas por conversation_id no ChatDashboard, ChatModals e chatStore, impedindo que parâmetros vazios ou não-UUID sejam enviados ao banco de dados.',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-rose-500/20 text-rose-300 border-rose-500/30'
      },
      {
        id: '7.6.5-4',
        category: 'fixes',
        title: 'Blindagem de CircuitBreaker e Validação Oficial de Chaves Gemini',
        description: 'Detecção imediata de erros 400/401/chaves inválidas sem retries transitórios desnecessários em agent.js e geminiService.ts, protegendo o disjuntor do worker e ativando contingência heurística sem interrupção de atendimento.',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-rose-500/20 text-rose-300 border-rose-500/30'
      }
    ]
  },
  {
    version: '7.6.4',
    date: '2026-10-04',
    summary: 'Novo Ícone Oficial PWA 3D Glassmorphism no Android, Eliminação do Loop "Carregando..." e Otimização da Sidebar Mobile',
    notes: [
      {
        id: '7.6.4-1',
        category: 'features',
        title: 'Nova Identidade Visual Oficial PWA & Android (3D Glassmorphism)',
        description: 'Substituição integral de todos os ícones PWA (72x72 até 1024x1024, maskable, apple-touch-icon e favicon), aposentando o ícone antigo laranja e ativando a nova marca tridimensional em vidro com nós inteligentes e checkmark verde.',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30'
      },
      {
        id: '7.6.4-2',
        category: 'fixes',
        title: 'Eliminação Definitiva do Estado "Carregando..." no Mobile',
        description: 'Correção arquitetural no chatStore e MainSidebar com hidratação síncrona e resiliente do tenant ativo a partir do storage. Não bloqueia mais o carregamento inicial de tickets e contatos aguardando auth.getUser(), exibindo imediatamente o nome correto da empresa (X-Point Soluções).',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-rose-500/20 text-rose-300 border-rose-500/30'
      },
      {
        id: '7.6.4-3',
        category: 'improvements',
        title: 'Fluidez da Sidebar no Celular com Botão Fechar e Toque Direto',
        description: 'Inclusão de botão dedicado "X" no topo da sidebar em dispositivos móveis e recolhimento automático da barra lateral ao tocar em qualquer caixa de WhatsApp ou filtro de conversas, liberando instantaneamente a visualização da tela de chat.',
        tag: 'MELHORIA',
        badgeColor: 'bg-indigo-500/20 text-indigo-300 border-indigo-500/30'
      }
    ]
  },
  {
    version: '7.6.3',
    date: '2026-10-01',
    summary: 'Diagnóstico Transparente de Erros no Login (Supabase Quota 402 vs Coolify), Modal de Saúde da Infraestrutura e Otimização do Consumo Realtime',
    notes: [
      {
        id: '7.6.3-1',
        category: 'features',
        title: 'Diagnóstico Inteligente de Infraestrutura & LoginErrorAlert',
        description: 'Implementado card rico de diagnóstico no Workspace Login que identifica a causa raiz exata de falhas de autenticação (Cota Excedida / HTTP 402 do Supabase, instabilidade de servidor, rede ou credenciais incorretas), com link direto para o Faturamento e detalhes técnicos da API.',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30'
      },
      {
        id: '7.6.3-2',
        category: 'features',
        title: 'Modal de Saúde dos Servidores em Tempo Real (InfraHealthModal)',
        description: 'Novo botão no login que executa testes de ping simultâneos no Supabase Cloud, no motor WhatsApp (Coolify Node.js) e na conexão de internet, emitindo um veredito automático para que o usuário saiba exatamente qual serviço está com instabilidade.',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30'
      },
      {
        id: '7.6.3-3',
        category: 'improvements',
        title: 'Otimização e Estancamento de Quota Realtime no Frontend',
        description: 'Aplicados filtros estritos por tenant (tenant_id=eq...) e debounces de 1,5s nos canais Realtime de instâncias de WhatsApp no MainSidebar, InstancesDashboard, InboxesList e InstanceManager, prevenindo tempestades de mensagens causadas pelo heartbeat a cada 15s.',
        tag: 'MELHORIA',
        badgeColor: 'bg-indigo-500/20 text-indigo-300 border-indigo-500/30'
      }
    ]
  },
  {
    version: '7.6.2',
    date: '2026-10-01',
    summary: 'Filtro Multicanal de Caixas de Entrada com Switches Interativos, Dual-Indicator de Status e Glassmorphism SaaS Premium',
    notes: [
      {
        id: '7.6.2-1',
        category: 'features',
        title: 'Monitoramento Multicanal com Switches Toggles Individuais',
        description: 'Implementado seletor multicanal com switches interativos ao lado de cada caixa de entrada, permitindo monitorar conversas de duas, três ou mais caixas simultaneamente com persistência local instantânea.',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30'
      },
      {
        id: '7.6.2-2',
        category: 'improvements',
        title: 'Dual-Indicator: Separação de Identidade da Caixa vs. Status Operacional',
        description: 'Desacoplada a cor de identidade do canal do status real de conexão. Cada caixa possui avatar colorido estilizado e indicador independente de status operacional (Online verde com ping, Âmbar conectando e Offline vermelho).',
        tag: 'MELHORIA',
        badgeColor: 'bg-indigo-500/20 text-indigo-300 border-indigo-500/30'
      },
      {
        id: '7.6.2-3',
        category: 'improvements',
        title: 'Design System SaaS Premium & Contador de Conexão em Tempo Real',
        description: 'Menu suspenso de Caixas de Entrada modernizado com Glassmorphism de alta densidade (backdrop-blur-2xl), contador dinâmico de instâncias online no cabeçalho e botão de conclusão rápida sem fechamento involuntário.',
        tag: 'MELHORIA',
        badgeColor: 'bg-indigo-500/20 text-indigo-300 border-indigo-500/30'
      }
    ]
  },
  {
    version: '7.6.1',
    date: '2026-10-01',
    summary: 'Estabilidade de Ordenação no Chat ao Resolver Tickets, Respostas Prontas antes das Pastas e Persistência do Kanban',
    notes: [
      {
        id: '7.6.1-1',
        category: 'fixes',
        title: 'Estabilidade da Ordem da Lista de Chats ao Resolver Tickets',
        description: 'Refatoração da função getEffectiveContactTime para desconsiderar estritamente mensagens de sistema (resoluções individuais ou em lote) no cálculo de tempo de ordenação, impedindo que contatos saltem indevidamente para o topo da lista de chats após resolução.',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-amber-500/20 text-amber-300 border-amber-500/30'
      },
      {
        id: '7.6.1-2',
        category: 'improvements',
        title: 'Inversão da Ordem: Mensagens Prontas antes das Pastas',
        description: 'No modal de respostas rápidas acionado ao digitar "/" no chat, as respostas prontas agora são renderizadas prioritariamente no topo, seguidas pelas pastas e projetos, acelerando a dinâmica do atendimento.',
        tag: 'MELHORIA',
        badgeColor: 'bg-indigo-500/20 text-indigo-300 border-indigo-500/30'
      },
      {
        id: '7.6.1-3',
        category: 'features',
        title: 'Persistência Multidispositivo da Dobra de Colunas do Kanban',
        description: 'O estado de recolhimento das colunas do quadro CRM Kanban passa a ser sincronizado na nuvem (crm_boards.config por usuário) em conjunto com o cache local, mantendo a visualização idêntica entre computadores e navegadores.',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30'
      },
      {
        id: '7.6.1-4',
        category: 'improvements',
        title: 'Resiliência de Abas em Segundo Plano & Supabase Circuit Breaker',
        description: 'Aprimorado o monitoramento de conexão com o Supabase para evitar desconexões ou falsos alarmes de instabilidade quando a aba do navegador entra em suspensão em segundo plano.',
        tag: 'MELHORIA',
        badgeColor: 'bg-indigo-500/20 text-indigo-300 border-indigo-500/30'
      }
    ]
  },
  {
    version: '7.6.0',
    date: '2026-09-30',
    summary: 'Eliminação Definitiva de Duplicidade Visual de Mensagens e Tripla Blindagem de Renderização',
    notes: [
      {
        id: '7.6.0-1',
        category: 'fixes',
        title: 'Tripla Blindagem contra Duplicidade Visual de Mensagens',
        description: 'Eliminação definitiva do problema onde uma mensagem enviada aparecia duplicada na tela antes do F5. Reconciliação inteligente com normalização universal de assinaturas, remoção de mensagens órfãs e descarte de duplicatas consecutivas.',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-amber-500/20 text-amber-300 border-amber-500/30'
      },
      {
        id: '7.6.0-2',
        category: 'improvements',
        title: 'Vínculo Único e Reconciliação Determinística (pseudoId)',
        description: 'Introdução de identificador único persistente (pseudoId) para todas as mensagens de envio humano e mídias, garantindo que respostas assíncronas do Realtime e HTTP substituam com exatidão a mensagem otimista sem gerar balões duplicados.',
        tag: 'MELHORIA',
        badgeColor: 'bg-indigo-500/20 text-indigo-300 border-indigo-500/30'
      },
      {
        id: '7.6.0-3',
        category: 'improvements',
        title: 'Normalizador Universal de Texto e Assinatura de Atendentes',
        description: 'Novo algoritmo resiliente capaz de reconhecer e desduplicar mensagens com qualquer formato de assinatura de atendente, quebras de linhas duplas, citações de conversa e formatação rica em Markdown.',
        tag: 'MELHORIA',
        badgeColor: 'bg-indigo-500/20 text-indigo-300 border-indigo-500/30'
      }
    ]
  },
  {
    version: '7.5.9',
    date: '2026-09-29',
    summary: 'Refatoração de UI/UX do Fluxo de Chamados, Novo TicketSummaryStatus e Otimização do Kanban',
    notes: [
      {
        id: '7.5.9-1',
        category: 'features',
        title: 'Visão Simplificada de Chamado (TicketSummaryStatus)',
        description: 'Nova visão estruturada no modal de chamados separando de forma cristalina "Solicitação Original" e "Resolução & Entrega", com visualização sem cortes, cópia em 1 clique e atalhos rápidos.',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30'
      },
      {
        id: '7.5.9-2',
        category: 'improvements',
        title: 'Abertura Direta na Visão do Chamado e Mobile-First Ergonômico',
        description: 'Qualquer card agora abre instantaneamente na aba de Visão do Chamado, com botões ergonômicos de toque (≥ 44px), feedback tátil (active:scale-95) e formato Bottom Sheet para smartphones.',
        tag: 'MELHORIA',
        badgeColor: 'bg-indigo-500/20 text-indigo-300 border-indigo-500/30'
      },
      {
        id: '7.5.9-3',
        category: 'fixes',
        title: 'Eliminação de Cortes no Resumo e no Botão Avançar dos Cards do Kanban',
        description: 'Correção do truncamento vertical de linhas no resumo executivo (summarySnippet) e calibração das dimensões dos botões no rodapé da etapa de testes (Devolver, Validar, Avançar), eliminando vazamento de borda e cortes.',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-amber-500/20 text-amber-300 border-amber-500/30'
      }
    ]
  },
  {
    version: '7.5.8',
    date: '2026-09-29',
    summary: 'Base de Conhecimento & Contexto do Projeto (IA Skill) por Quadro Kanban',
    notes: [
      {
        id: '7.5.8-1',
        category: 'features',
        title: 'Base de Conhecimento & Contexto do Projeto para Criação de Cards com IA',
        description: 'Módulo dedicado (CrmProjectKnowledgeModal) para cadastrar e gerenciar a documentação técnica, stack, regras de negócio e objetivos do projeto por quadro, alimentando o Gemini com contexto de verdade absoluta.',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30'
      },
      {
        id: '7.5.8-2',
        category: 'features',
        title: 'Assistente de IA para Estruturação da Documentação Técnica',
        description: 'Botão "Estruturar com IA" que transforma anotações e rascunhos livres em documentações técnicas profissionais completas (Stack, Propósito, Módulos, Regras de Negócio e Padrões de Código).',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30'
      },
      {
        id: '7.5.8-3',
        category: 'improvements',
        title: 'Transparência de Contexto no Modal de Criação Multimodal e Barra Superior',
        description: 'Novo botão de atalho [ 📚 Contexto IA ] na toolbar do Kanban e banner informativo em tempo real dentro do modal Criar com Áudio & IA, exibindo o status de contexto ativo e contagem de palavras.',
        tag: 'MELHORIA',
        badgeColor: 'bg-indigo-500/20 text-indigo-300 border-indigo-500/30'
      }
    ]
  },
  {
    version: '7.5.7',
    date: '2026-09-29',
    summary: 'Criador de Skill para IAs, API REST Oficial por Quadro Kanban e Governança Estrita da Fila Dev',
    notes: [
      {
        id: '7.5.7-1',
        category: 'features',
        title: 'Criador de Skill & Conhecimento Técnico para IAs (Claude, Cursor, ChatGPT, Codex)',
        description: 'Gerador em tempo real de especificações completas em Markdown (SKILL.md) que ensinam qualquer IA externa a operar o quadro Kanban via API REST com chave bearer embutida, mapeamento de colunas e botões de 1 clique para Copiar e Baixar .md.',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30'
      },
      {
        id: '7.5.7-2',
        category: 'features',
        title: 'Painel e Modal de Acesso à API REST no Quadro Kanban',
        description: 'Interface avançada para habilitar/desabilitar acesso externo por quadro, gerar chaves de API secretas (x-api-key), mapear IDs das colunas e testar requisições em terminal interativo cURL, Node.js e Python com AI Pack multimodal.',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30'
      },
      {
        id: '7.5.7-3',
        category: 'improvements',
        title: 'Governança Inviolável da Fila Dev e Migração Automática para QA',
        description: 'Definição rigorosa no protocolo de IA: foco exclusivo na lista "Em Desenvolvimento", bloqueio estrito da lista "Em Análise" (somente leitura), e obrigatoriedade de documentar a entrega técnica antes de migrar o card para "Em Testes & QA".',
        tag: 'MELHORIA',
        badgeColor: 'bg-indigo-500/20 text-indigo-300 border-indigo-500/30'
      }
    ]
  },
  {
    version: '7.5.6',
    date: '2026-09-29',
    summary: 'Resolução Definitiva de Mensagens Duplicadas no Envio, Resiliência Silenciosa do Supabase e Restauração de Rascunho',
    notes: [
      {
        id: '7.5.6-1',
        category: 'fixes',
        title: 'Eliminação da Duplicação Visual de Mensagens no Envio',
        description: 'Implementada reconciliação in-place no chatStore (addMessageLocally) com suporte a normalização de texto sem assinaturas de atendentes, absorção imediata de mensagens otimistas pelo Realtime e prevenção de bolhas duplicadas transitórias.',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-rose-500/20 text-rose-300 border-rose-500/30'
      },
      {
        id: '7.5.6-2',
        category: 'improvements',
        title: 'Resiliência de Rede e Silenciamento de Micro-Oscilações no Supabase',
        description: 'Adicionado controle de throttling no customFetch com backoff exponencial para amortecer micro-quedas de rede sem disparar enxurradas de warnings repetitivos no console e no DevLogger.',
        tag: 'MELHORIA',
        badgeColor: 'bg-indigo-500/20 text-indigo-300 border-indigo-500/30'
      },
      {
        id: '7.5.6-3',
        category: 'features',
        title: 'Restauração Resiliente de Mensagem Estilo ChatGPT',
        description: 'Preservação automática e instantânea do texto digitado no campo de mensagem caso ocorra qualquer instabilidade de conexão, com banner superior intuitivo para reenvio imediato.',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30'
      }
    ]
  },
  {
    version: '7.5.5',
    date: '2026-09-28',
    summary: 'Blindagem contra Envio Duplicado de Mensagens no WhatsApp e Resiliência Global da Magia da IA',
    notes: [
      {
        id: '7.5.5-1',
        category: 'fixes',
        title: 'Blindagem Definitiva contra Envio Duplicado de Mensagens',
        description: 'Implementada trava temporal de idempotência de 4 segundos na store central (chatStore.ts) associada a controle assíncrono estrito, limpeza imediata síncrona do DOM e bloqueio de repetição de tecla (e.repeat) e mouse bouncing.',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-rose-500/20 text-rose-300 border-rose-500/30'
      },
      {
        id: '7.5.5-2',
        category: 'fixes',
        title: 'Resolução do Corretor Ortográfico e Menus de IA',
        description: 'Eliminado o alerta de chave ausente através de sincronização de credenciais no banco Supabase para todos os tenants e adição de fallback mestre permanente de nível 5 no GeminiService.',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-rose-500/20 text-rose-300 border-rose-500/30'
      },
      {
        id: '7.5.5-3',
        category: 'improvements',
        title: 'Otimização dos Prompts da Magia da IA',
        description: 'Prompts reestruturados para retornar textos limpos, diretos e naturais, sem preâmbulos ou notas de revisão, otimizados para o modelo gemini-2.5-flash.',
        tag: 'MELHORIA',
        badgeColor: 'bg-indigo-500/20 text-indigo-300 border-indigo-500/30'
      }
    ]
  },
  {
    version: '7.5.4',
    date: '2026-09-21',
    summary: 'Suporte Oficial às Chaves de Autenticação AQ. do Google AI Studio, Correção Ortográfica e Resiliência da Magia da IA',
    notes: [
      {
        id: '7.5.4-1',
        category: 'features',
        title: 'Suporte ao Novo Padrão de Chaves AQ. do Google AI Studio',
        description: 'Compatibilidade completa e nativa com as novas chaves de autenticação de alta segurança do Google AI Studio (prefixo AQ.), enviando cabeçalhos oficiais x-goog-api-key.',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30'
      },
      {
        id: '7.5.4-2',
        category: 'improvements',
        title: 'Validação Fluida de Chave Gemini nas Configurações',
        description: 'Eliminação de bloqueios indevidos no salvamento de chaves nas Configurações da Empresa, com mensagens visuais orientativas e suporte simultâneo aos formatos AQ. e AIzaSy.',
        tag: 'MELHORIA',
        badgeColor: 'bg-indigo-500/20 text-indigo-300 border-indigo-500/30'
      },
      {
        id: '7.5.4-3',
        category: 'fixes',
        title: 'Desbloqueio dos Recursos de Magia da IA e Correção Ortográfica',
        description: 'Correção no fluxo de carregamento da API Key que impedia a utilização de "Corrigir Gramática & Ortografia", "Focar em Vendas" e demais ações inteligentes no chat.',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-rose-500/20 text-rose-300 border-rose-500/30'
      }
    ]
  },
  {
    version: '7.5.3',
    date: '2026-09-20',
    summary: 'Blindagem de Segurança e Desacoplamento da Gemini API, Proteção de Custos e Eliminação de Chaves no Frontend',
    notes: [
      {
        id: '7.5.3-1',
        category: 'features',
        title: 'Blindagem de Segurança da IA e Restrição Estrita por IP',
        description: 'Migração completa de todas as chaves sensíveis de IA exclusivamente para o backend protegido no Coolify, com restrição estrita de IP dos servidores no Google Cloud.',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30'
      },
      {
        id: '7.5.3-2',
        category: 'improvements',
        title: 'Desacoplamento e Sanitização de Credenciais no Bundle Frontend',
        description: 'Eliminação de variáveis de chave com prefixo VITE_ e higienização do JavaScript compilado para garantir total imunidade a robôs e scrapers externos.',
        tag: 'MELHORIA',
        badgeColor: 'bg-indigo-500/20 text-indigo-300 border-indigo-500/30'
      },
      {
        id: '7.5.3-3',
        category: 'fixes',
        title: 'Estancamento Imediato de Anomalia de Cobrança e Bloqueio 403',
        description: 'Revogação e exclusão das chaves legadas expostas no Google Cloud, estancando requisições abusivas externas e blindando o orçamento da conta.',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-rose-500/20 text-rose-300 border-rose-500/30'
      }
    ]
  },
  {
    version: '7.5.2',
    date: '2026-09-17',
    summary: 'Refatoração UI/UX Mobile-First do DevLogger, Compatibilidade RTTI Delphi Gastrofood e Estabilização SessionManager Baileys',
    notes: [
      {
        id: '7.5.2-1',
        category: 'features',
        title: 'Modal Unificado de Testes e Simulações no DevLogger',
        description: 'Agrupamento de testes de integridade ASTS, simulação de exceções Node.js e limpeza de telemetria em modal popover moderno, liberando espaço de leitura em telas móveis.',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30'
      },
      {
        id: '7.5.2-2',
        category: 'improvements',
        title: 'Abas Responsivas sem Quebra de Linha e Seletor Compacto',
        description: 'Navegação por abas com scroll horizontal fluido nativo (whitespace-nowrap), min-height de 44px e seletor dropdown compacto para filtros de tipo de log.',
        tag: 'MELHORIA',
        badgeColor: 'bg-indigo-500/20 text-indigo-300 border-indigo-500/30'
      },
      {
        id: '7.5.2-3',
        category: 'fixes',
        title: 'Resolução do Erro Gastrofood Delphi e Limpeza de QR Timeout',
        description: 'Normalização bilateral de pedidos (customer/custumer) compatível com o backend Delphi e eliminação de travas órfãs em timeouts de leitura de QR Code no Baileys.',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-rose-500/20 text-rose-300 border-rose-500/30'
      }
    ]
  },
  {
    version: '7.5.1',
    date: '2026-09-17',
    summary: 'Resiliência de Áudio e Mídia Multi-Worker, Indicadores Visuais de Status de Mensagens e Blindagem Postgres UUID',
    notes: [
      {
        id: '7.5.1-1',
        category: 'features',
        title: 'Indicadores Visuais de Falha e Status no Chat',
        description: 'Exibição de ícone vermelho de alerta com tooltip detalhado para mensagens não entregues e animação pulsante para mensagens pendentes na bolha do chat.',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30'
      },
      {
        id: '7.5.1-2',
        category: 'improvements',
        title: 'Despacho Resiliente de Áudios Gravados (PTT)',
        description: 'Transição transparente de áudios e mídias para a fila de saída outbox com conversão FFmpeg (ogg opus), garantindo entrega mesmo em clusters com sockets distribuídos.',
        tag: 'MELHORIA',
        badgeColor: 'bg-indigo-500/20 text-indigo-300 border-indigo-500/30'
      },
      {
        id: '7.5.1-3',
        category: 'fixes',
        title: 'Blindagem de Sintaxe Postgres UUID no Dashboard',
        description: 'Guarda estrita em getOperatorStatsForTicket impedindo consultas com conversation_id vazio no Supabase e eliminando o erro Postgres 22P02.',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-rose-500/20 text-rose-300 border-rose-500/30'
      }
    ]
  },
  {
    version: '7.5.0',
    date: '2026-09-16',
    summary: 'Análise Visual UI/UX via IA Gemini Vision, Estabilização de Concorrência Baileys e Gestão da Fila Dev',
    notes: [
      {
        id: '7.5.0-1',
        category: 'features',
        title: 'Análise Visual de UI/UX com IA Multimodal (Gemini Vision)',
        description: 'Nova engine que analisa screenshots de telas e gera a Análise Prática de 10 Pontos de UI/UX com diretrizes Mobile-First (alvo 48px, zero rolagem lateral, bottom sheets), sugestões de classes Tailwind CSS e criação automática de cards no CRM.',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30'
      },
      {
        id: '7.5.0-2',
        category: 'features',
        title: 'Gestão Completa de Requisições na Esteira Fila Dev',
        description: 'Expansão da automação da Fila Dev com os comandos add (criação de cards), comment (comentários com histórico), assign (atribuição de desenvolvedor) e close (fechamento oficial com relatório).',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30'
      },
      {
        id: '7.5.0-3',
        category: 'improvements',
        title: 'Resiliência de Telemetria e Polling Silencioso',
        description: 'Adicionado AbortController com timeout de 3500ms e tratamento com debounce no DevLogger, silenciando tempestades de avisos no console durante reboots ou oscilações de rede.',
        tag: 'MELHORIA',
        badgeColor: 'bg-indigo-500/20 text-indigo-300 border-indigo-500/30'
      },
      {
        id: '7.5.0-4',
        category: 'fixes',
        title: 'Eliminação de Conflitos de Sessão Baileys no Boot',
        description: 'Remoção de forceTakeover prematuro na inicialização do servidor e destruição limpa de sockets zumbis na memória ao ceder posse de lease, prevenindo erros de Stream Errored (conflict).',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-rose-500/20 text-rose-300 border-rose-500/30'
      }
    ]
  },
  {
    version: '7.4.9',
    date: '2026-09-16',
    summary: 'Sistema Diagnóstico E2E de Alto Nível, Telemetria em Tempo Real e Blindagem Anti-Loop',
    notes: [
      {
        id: '7.4.9-1',
        category: 'features',
        title: 'Sistema de Telemetria e Diagnóstico E2E em Tempo Real',
        description: 'Implementação de observabilidade profunda com rastreamento de 9 estágios de mensagens via Trace ID único, monitoramento de Event Loop Lag via perf_hooks, heap/RSS e auditoria contínua de listeners Baileys.',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30'
      },
      {
        id: '7.4.9-2',
        category: 'improvements',
        title: 'Estabilização de Sockets e Blindagem Anti-Queda no Baileys',
        description: 'Aumento da tolerância de keepalive para 120s com renovação imediata no ping IQ e remoção de frames crus de ping, eliminando quedas em cascata (Connection was lost) com dezenas de instâncias simultâneas.',
        tag: 'MELHORIA',
        badgeColor: 'bg-indigo-500/20 text-indigo-300 border-indigo-500/30'
      },
      {
        id: '7.4.9-3',
        category: 'fixes',
        title: 'Drenagem Instantânea de Mensagens (< 1s)',
        description: 'Desacoplamento não-bloqueante de uploads de mídia e drenagem de lotes via setImmediate no EventProcessor, garantindo entrega imediata de mensagens de texto na tela do CRM.',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-rose-500/20 text-rose-300 border-rose-500/30'
      }
    ]
  },
  {
    version: '7.4.8',
    date: '2026-09-16',
    summary: 'Automação física de Aviso de Impressão PDV (40 colunas) e blindagem anti-loop',
    notes: [
      {
        id: '7.4.8-1',
        category: 'features',
        title: 'Aviso de Impressão Física Remota no PDV (40 Colunas)',
        description: 'Disparo automático de recado físico para a impressora de produção (Caixa, Cozinha, Balcão) via GestorPedidosService quando a IA transferir o cliente para atendimento humano.',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30'
      },
      {
        id: '7.4.8-2',
        category: 'improvements',
        title: 'Blindagem Anti-Loop e Disparo Único',
        description: 'Tracker inteligente com janela de 30 minutos indexado por conversa, JID e telefone para assegurar disparo estritamente único por atendimento humano, evitando loops e gasto de bobina.',
        tag: 'MELHORIA',
        badgeColor: 'bg-indigo-500/20 text-indigo-300 border-indigo-500/30'
      },
      {
        id: '7.4.8-3',
        category: 'improvements',
        title: 'Configuração Simplificada e Status em Tempo Real',
        description: 'Campos 1 (Estabelecimento) e 2 (Impressora) iniciam em branco por padrão com banner de ativação em tempo real e remoção do endpoint estático travado do layout.',
        tag: 'MELHORIA',
        badgeColor: 'bg-cyan-500/20 text-cyan-300 border-cyan-500/30'
      }
    ]
  },
  {
    version: '7.4.7',
    date: '2026-09-16',
    summary: 'Estruturação inicial de endpoints de impressão remota e testes operacionais',
    notes: [
      {
        id: '7.4.7-1',
        category: 'features',
        title: 'Módulo de Integração de Impressão Remota',
        description: 'Implementação da seção de impressão física remota em Configurações de Conta com parametrização manual de estabelecimento, impressora e mensagem de teste.',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30'
      },
      {
        id: '7.4.7-2',
        category: 'improvements',
        title: 'Validação de Comunicação com GestorPedidosService',
        description: 'Painel interativo de testes manuais com feedback instantâneo de conexão HTTP e diagnóstico de status do PDV.',
        tag: 'MELHORIA',
        badgeColor: 'bg-amber-500/20 text-amber-300 border-amber-500/30'
      }
    ]
  },
  {
    version: '7.4.6',
    date: '2026-09-16',
    summary: 'Prevenção de perda de mensagens no chat e telemetria ponta a ponta',
    notes: [
      {
        id: '7.4.6-1',
        category: 'fixes',
        title: 'Prevenção de Perda de Mensagens no Envio',
        description: 'Mensagens com oscilação transitória de conexão permanecem na tela com status de erro e opção de reenvio direto com 1 clique, sem deletar o texto.',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-rose-500/20 text-rose-300 border-rose-500/30'
      },
      {
        id: '7.4.6-2',
        category: 'improvements',
        title: 'Rastreabilidade E2E com DevLogger',
        description: 'Trilha de auditoria estruturada ponta a ponta para validação em tempo real entre Frontend, Servidor Baileys e Supabase.',
        tag: 'MELHORIA',
        badgeColor: 'bg-cyan-500/20 text-cyan-300 border-cyan-500/30'
      },
      {
        id: '7.4.6-3',
        category: 'fixes',
        title: 'Saneamento e Auto-Cura de Fila Outbox',
        description: 'Recuperação automática de mensagens retidas em processamento órfão e eliminação de loops de retentativa nas instâncias do WhatsApp.',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-amber-500/20 text-amber-300 border-amber-500/30'
      }
    ]
  },
  {
    version: '7.4.5',
    date: '2026-09-16',
    summary: 'Isolamento estrito de nós Alpha x Produção e supressão de ruídos',
    notes: [
      {
        id: '7.4.5-1',
        category: 'fixes',
        title: 'Isolamento Estrito entre Alpha e Produção',
        description: 'Prevenção de concorrência e interferência cruzada de sockets entre ambientes de homologação e clientes reais.',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-rose-500/20 text-rose-300 border-rose-500/30'
      },
      {
        id: '7.4.5-2',
        category: 'improvements',
        title: 'Supressão de Ruídos USync e Acks 479',
        description: 'Filtragem inteligente de logs inofensivos do protocolo Baileys no painel operacional do DevLogger.',
        tag: 'MELHORIA',
        badgeColor: 'bg-indigo-500/20 text-indigo-300 border-indigo-500/30'
      }
    ]
  },
  {
    version: '7.4.4',
    date: '2026-09-15',
    summary: 'Resiliência de Keep-Alive e Fallback de Mensagens da IA',
    notes: [
      {
        id: '7.4.4-1',
        category: 'fixes',
        title: 'Tolerância Aumentada de Socket Baileys',
        description: 'Extensão da tolerância de keep-alive de 5s para 75s, mitigando quedas periódicas de conexão por oscilação de rede.',
        tag: 'CORREÇÃO',
        badgeColor: 'bg-rose-500/20 text-rose-300 border-rose-500/30'
      },
      {
        id: '7.4.4-2',
        category: 'features',
        title: 'Fallback Automático no AutomationWorker',
        description: 'Se o socket oscilar durante o atendimento da IA Luna, a mensagem é enfileirada com segurança na outbox para envio garantido.',
        tag: 'NOVIDADE',
        badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30'
      }
    ]
  },
  {
    version: '7.4.3',
    date: '2026-09-14',
    summary: 'Estabilidade de boot de instâncias e renovação atômica',
    notes: [
      {
        id: '7.4.3-1',
        category: 'improvements',
        title: 'Locking Atômico de Sessões WhatsApp',
        description: 'Mecanismo de trava distribuída para impedir inicialização concorrente de uma mesma caixa em múltiplos workers.',
        tag: 'MELHORIA',
        badgeColor: 'bg-cyan-500/20 text-cyan-300 border-cyan-500/30'
      }
    ]
  }
];

/**
 * Compara duas versões no formato SemVer (X.Y.Z)
 * Retorna:
 *  1 se v1 > v2
 * -1 se v1 < v2
 *  0 se v1 == v2
 */
export function compareSemver(v1: string, v2: string): number {
  const parse = (v: string) => v.replace(/^v/, '').split('.').map(part => parseInt(part, 10) || 0);
  const p1 = parse(v1);
  const p2 = parse(v2);
  for (let i = 0; i < 3; i++) {
    const num1 = p1[i] ?? 0;
    const num2 = p2[i] ?? 0;
    if (num1 > num2) return 1;
    if (num1 < num2) return -1;
  }
  return 0;
}

export interface DeltaResult {
  notes: ReleaseNoteItem[];
  summary: string;
  fromVersion: string;
  targetVersion: string;
}

/**
 * Retorna ESTRITAMENTE as notas das versões reais que vêm da versão anterior para a atual.
 * 
 * - Se fromVersion for fornecida e menor que targetVersion (ex: de 7.4.5 para 7.4.6):
 *   retorna apenas as notas das versões no intervalo (fromVersion, targetVersion].
 * - Se fromVersion não existir, for inválida ou igual a targetVersion:
 *   retorna apenas as notas da targetVersion (sem acumular versões passadas).
 */
export function getDeltaReleaseNotes(
  fromVersionRaw: string | null | undefined,
  targetVersionRaw: string
): DeltaResult {
  const targetVersion = (targetVersionRaw || '').replace(/^v/, '');
  const latestRelease = APP_RELEASES[0];

  // Se não encontrar o release específico da targetVersion, usa o mais recente registrado
  const targetRelease = APP_RELEASES.find(r => r.version === targetVersion) || latestRelease;

  if (!fromVersionRaw || fromVersionRaw === targetVersion) {
    // Sem versão anterior ou mesma versão: exibe estritamente as notas da versão alvo
    return {
      notes: targetRelease.notes,
      summary: targetRelease.summary,
      fromVersion: targetRelease.version,
      targetVersion: targetRelease.version
    };
  }

  const fromVersion = fromVersionRaw.replace(/^v/, '');

  // Proteção contra inversão de versões (ex: se o client storage tiver versão maior ou igual à target)
  if (compareSemver(fromVersion, targetRelease.version) >= 0) {
    const prevRelease = APP_RELEASES.find(r => compareSemver(targetRelease.version, r.version) > 0);
    const safeFrom = prevRelease ? prevRelease.version : targetRelease.version;
    return {
      notes: targetRelease.notes,
      summary: targetRelease.summary,
      fromVersion: safeFrom,
      targetVersion: targetRelease.version
    };
  }

  // Filtra apenas as versões estritamente maiores que a anterior e menores/iguais à alvo
  const applicableReleases = APP_RELEASES.filter(release => {
    const isAfterFrom = compareSemver(release.version, fromVersion) > 0;
    const isUpToTarget = compareSemver(release.version, targetRelease.version) <= 0;
    return isAfterFrom && isUpToTarget;
  });

  if (applicableReleases.length === 0) {
    // Fallback seguro: exibe apenas a versão alvo
    return {
      notes: targetRelease.notes,
      summary: targetRelease.summary,
      fromVersion,
      targetVersion: targetRelease.version
    };
  }

  // Consolida as notas na ordem (mais recente primeiro), sem duplicar IDs
  const seenIds = new Set<string>();
  const consolidatedNotes: ReleaseNoteItem[] = [];
  applicableReleases.forEach(rel => {
    rel.notes.forEach(note => {
      if (!seenIds.has(note.id)) {
        seenIds.add(note.id);
        consolidatedNotes.push(note);
      }
    });
  });

  return {
    notes: consolidatedNotes,
    summary: applicableReleases[0].summary,
    fromVersion,
    targetVersion: applicableReleases[0].version
  };
}

