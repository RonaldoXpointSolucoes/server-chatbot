import dotenv from 'dotenv';
dotenv.config({ path: '.env' });
dotenv.config({ path: 'server/.env' });
import { createClient } from '@supabase/supabase-js';
import { pipeline } from '../src/embeddings/pipeline.js';
import {
  computeNormalizedHash,
  semanticChunkDocument,
  hybridRetrieveKnowledge
} from '../src/api-gateway/knowledge-curator.js';

const XPOINT_TENANT_ID = '8b1e427b-2321-4ea7-9d7e-90f7d5cbad21';
const COMERCIAL_XPOINT_INSTANCE_ID = 'f695a096-cb11-48aa-b603-27f0d41ae97d';

const SDR_BOT_ID = '000b0958-4441-4275-92ee-99c1057e9f90';
const ORCHESTRATOR_BOT_ID = '7303166c-25e0-4105-b737-2ecaa334027d';
const CLOSER_BOT_ID = '91b40827-e59a-4c6a-9411-37a9d4968466';

const supabaseUrl = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

if (!supabaseUrl || !supabaseKey) {
  console.error('Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY');
  process.exit(1);
}

const supabase = createClient(supabaseUrl, supabaseKey, { auth: { persistSession: false } });

const XPOINT_CURATED_DOCUMENTS = [
  {
    name: 'Ecossistema Oficial X-Point Soluções (+25 Anos) — Institucional, Segmentos e Playbook SDR',
    category: 'Institucional & Playbook Comercial SDR',
    markdown: `# X-Point Soluções Tecnológicas — +25 Anos Liderando Software e Automação para Alimentação

> **Portal Institucional Oficial:** https://xpointsolucoes.com.br/
> **Configurador 3D Oficial de Totens (Hardware CNC):** https://totem.xpointsolucoes.com.br

## 1. Quem é a X-Point Soluções Tecnológicas
- A **X-Point Soluções Tecnológicas** está há **mais de 25 anos no mercado** (atuando desde o início dos anos 2000) construindo soluções completas de software, aplicativos, automação comercial, inteligência artificial e autoatendimento.
- **Especialidade Absoluta em Negócios de Alimentação (Food Service):** Falando em software para quem vende alimento, a X-Point está entre as melhores e mais completas plataformas do Brasil. **Vendeu alimento, nós temos automações de última geração** — um único fornecedor integrando salão, balcão, cozinha, delivery, fiscal, estoque, financeiro, equipe, totens e marketing.
- **Sede e Showroom Presencial:** Praça Miguel Ortega, 340 - Loja 5, Parque Assunção, Taboão da Serra / São Paulo - SP.
- **Canais Oficiais de Atendimento:**
  - **Comercial:** (11) 99164-9959 | comercial@xpointsolucoes.com.br
  - **Suporte Especialista:** (11) 4135-1987 / (11) 94135-1987
  - **Financeiro:** (11) 94770-6935 | financeiro@xpointst.com.br
  - **Horário Presencial / Showroom / Consultores Humanos:** Segunda a Sexta, das 08h00 às 19h00 (Atendimento Consultivo Digital via IA funciona 24 horas por dia, 7 dias por semana).

## 2. Segmentos Atendidos pela X-Point Soluções
Nossa arquitetura é 100% modular e atende sob medida praticamente qualquer operação gastronômica e comercial:
- **Fast Food, Hamburguerias e Lanchonetes:** PDV ultrarrápido, Totens de Autoatendimento sem fila, KDS Cozinha com narração por voz, Painel de Senha na TV, Combos personalizáveis e Delivery integrado.
- **Restaurantes (À La Carte, Executivos e Self-Service por Quilo):** Controle completo de mesas, App Garçom direto no celular ou nas maquininhas SmartPOS Stone e Rede, integração com balanças, divisão inteligente de conta e emissão fiscal.
- **Bares, Baladas, Pubs e Casas Noturnas:** Comandas eletrônicas individuais, controle de entrada/consumação, lançamento móvel rápido na pista/mesas via SmartPOS Stone/Rede (lança pedido e cobra no mesmo aparelho), giro rápido de bar e fechamento sem fila.
- **Churrascarias, Rodízios e Espetarias:** Controle de rodízio, bebidas, adicionais, mesas, garçons em tempo real e KDS de produção.
- **Pizzarias e Esfiharias:** Regras avançadas de meio a meio/sabores fracionados, bordas, massas, Gestor Delivery com rotas inteligentes e App Motoboy com PIX na entrega.
- **Açaiterias, Sorveterias, Padarias, Confeitarias e Cafeterias:** Montagem passo a passo de complementos/adicionais (cotas grátis e adicionais pagos), pesagem em balança, autoatendimento rápido e programa de fidelidade/influenciadores.
- **Dark Kitchens, Operações 100% Delivery, Food Trucks, Franquias e Redes Multi-Loja:** Centralização de pedidos iFood/99Food/Rappi/Uber Eats/Wabiz + App de Delivery Próprio sem comissão (GastroFood) + gestão financeira em nuvem no celular (Financeiro Mobile).
- **Outros Segmentos para Hardware Totem Pro (Gabinetes CNC):** Clínicas, laboratórios, varejo, recepção corporativa, mercados e igrejas/eventos.

## 3. Playbook Obrigatório de Qualificação SDR (Quando o Cliente Diz "Vim pelo site e quero conhecer as soluções")
Quando um cliente chega pelo botão do site institucional (https://xpointsolucoes.com.br/) ou envia uma abertura ampla como *"Vim pelo site e quero conhecer as soluções da X-Point"*, *"Quais sistemas vocês têm?"* ou *"Quero automatizar minha empresa"*:
1. **NUNCA assuma de imediato que ele procura apenas gabinete físico de Totem em MDF!** A palavra *"soluções"* na X-Point abrange **Software ERP/PDV**, **Aplicativos de Salão/Garçom/KDS**, **Delivery Próprio & Marketplaces**, **Totens de Autoatendimento (Software e Hardware)** e **Serviços/Implantação**.
2. **Acolha como um SDR Consultivo Sênior:**
   - Destaque brevemente que há **mais de 25 anos** a X-Point desenvolve tecnologia completa de ponta a ponta para negócios de alimentação e automação comercial.
   - Apresente um panorama claro e enxuto das frentes (Software ERP/PDV & Fiscal, Atendimento de Salão/Garçom/KDS/Balada, Delivery Próprio & Integrações iFood/Stone/Rede, e Totens de Autoatendimento + IA no WhatsApp).
   - Sempre envie o link oficial **https://xpointsolucoes.com.br/** para o cliente visualizar todas as soluções.
3. **Faça Diagnóstico Consultivo (Descubra o Negócio e a Dor):**
   - Pergunte **qual é o segmento/tipo de negócio dele** (restaurante, fast food, hamburgueria, pizzaria, balada/bar, churrascaria, açaiteria, padaria, clínica, etc.);
   - Pergunte **o que ele está buscando resolver hoje**: se procura **Software/Sistema de Gestão (ERP, PDV, Garçom, Delivery, Fiscal)**, **Totem de Autoatendimento**, ou **automatizar a operação inteira do zero**.
4. **Direcionamento Inteligente Pós-Resposta do Lead:**
   - Se a dor for **fila no caixa / falta de mão de obra no balcão**: recomende *Totem de Autoatendimento (Software + Hardware Totem Pro) + Cardápio Digital QR Code + Painel de Senha na TV*.
   - Se a dor for **comanda de papel, erro de pedido na cozinha ou demora no salão/balada**: recomende *App Garçom (no celular ou direto na maquininha Stone/Rede) + Gestor de Pedidos KDS com narração por voz + ERP DataDivas*.
   - Se a dor for **taxas altas do iFood ou bagunça nas entregas/motoboys**: recomende *GastroFood (app próprio sem comissão) + Cardápio Digital + Gestor Delivery (rotas em tempo real) + App Motoboy com PIX integrado + integração nativa iFood/Rappi/Lalamove*.
   - Se a dor for **descontrole financeiro, estoque, nota fiscal ou RH/ponto**: recomende *ERP DataDivas + Financeiro Mobile (faturamento ao vivo no celular) + GFood NF-e + PontoGestor*.`
  },
  {
    name: 'Catálogo Completo de Softwares e Aplicativos X-Point — Salão, Cozinha, Delivery e ERP DataDivas',
    category: 'Portfólio de Softwares X-Point',
    markdown: `# Catálogo Oficial de Softwares e Aplicativos — X-Point Soluções (https://xpointsolucoes.com.br/)

Todas as soluções abaixo foram desenvolvidas pela X-Point Soluções Tecnológicas e conversam nativamente entre si e com o ERP DataDivas em tempo real.

## 1. ERP DataDivas — ERP Completo: Mesa, Comanda, Delivery, PDV, Estoque, Financeiro e Fiscal
- **Página oficial:** https://xpointsolucoes.com.br/produtos/datadivas
- **O que é:** Um dos ERPs gastronômicos mais completos e sólidos do Brasil, com mais de 20 a 25 anos de evolução contínua em milhares de operações reais.
- **Módulos inclusos:**
  - **Frente de Caixa (PDV):** Venda rápida de balcão, integração TEF (Stone, Rede, PayGo, Destaxa, Cielo, Mercado Pago, PagSeguro), PIX integrado e balanças.
  - **Atendimento de Mesa e Comanda Eletrônica:** Mapa de mesas e comandas em tempo real (ideal para restaurantes, bares, baladas, churrascarias e padarias), transferência/junção de mesas e divisão de conta.
  - **Módulo Delivery Centralizado:** Recebe pedidos de iFood, 99Food, Rappi, Uber Eats, Wabiz, Anota AI, GastroFood e Cardápio Digital sem redigitação.
  - **Estoque, Compras e Ficha Técnica:** Baixa automática de insumos conforme vendas, controle de CMV e alertas de reposição.
  - **Gestão Financeira e Módulos Fiscais:** Contas a pagar/receber, fluxo de caixa, conciliação e emissão fiscal completa (NFC-e, SAT Fiscal, NF-e).

## 2. App Garçom — Pedidos na Mesa Direto para a Cozinha (Celular & Maquininhas Stone e Rede)
- **Página oficial:** https://xpointsolucoes.com.br/produtos/app-garcom
- **Disponível em:** Google Play, App Store e **direto nas maquininhas SmartPOS Stone e Rede** (Parceiro Oficial Stone e Rede!).
- **Principais diferenciais:**
  - Elimina 100% a comanda de papel e erros de transcrição: o garçom lança na mesa e o pedido já sai ou é narrado na cozinha.
  - **Pedido + Pagamento no Mesmo Aparelho (Stone e Rede):** O garçom lança o pedido, fecha a conta e passa o cartão/PIX na mesma maquininha SmartPOS, acelerando o giro de mesa e operação de bares/baladas.
  - Regras inteligentes de acompanhamentos, adicionais, ponto da carne, observações e sugestões automáticas.

## 3. Cardápio Digital — QR Code para Mesa e Loja Online para Delivery
- **Página oficial:** https://xpointsolucoes.com.br/produtos/cardapio-digital
- **Como funciona:**
  - **No Salão (QR Code na Mesa):** O cliente escaneia o QR Code na mesa pelo próprio celular, escolhe os pratos/bebidas com fotos e envia direto para a cozinha sem precisar esperar garçom.
  - **No Delivery e Retirada:** Link próprio personalizado do restaurante para o cliente pedir de casa com pagamento integrado e zero comissão para marketplaces.
- **Integrações nativas:** ERP DataDivas, Gestor de Pedidos (KDS), App Motoboy e Financeiro Mobile.

## 4. GastroFood — Seu App e Plataforma de Delivery Próprio, Sem Comissão
- **Página oficial:** https://xpointsolucoes.com.br/produtos/gastrofood
- **Disponível em:** Web, Google Play e App Store.
- **Proposta de valor:** Experiência completa estilo iFood, porém **sem pagar comissão por pedido**. Permite cardápios ricos com passos/complementos, cálculo automático de raio/taxa de entrega por KM ou bairro, pagamento online seguro (PIX Online e Cartão), acompanhamento em tempo real e integração total com o PDV DataDivas e atendimento por IA no WhatsApp.

## 5. Gestor de Pedidos (KDS) — Cozinha Sem Papel, Sem Erro e com Narração por Voz
- **Página oficial:** https://xpointsolucoes.com.br/produtos/gestor-de-pedidos
- **Revolução na cozinha:** Substitui impressoras/comandas de papel por telas KDS inteligentes na cozinha/bar.
- **Diferencial Exclusivo de Narração Automática:** Quando um pedido entra (do salão, totem, iFood ou delivery), o Gestor de Pedidos **narra por voz clara e precisa os itens solicitados**, mantendo a equipe sincronizada sem parar para ler papel!
- Ao finalizar o preparo em 1 toque, notifica automaticamente o **App Garçom** (para levar à mesa), o **App Motoboy** (para despacho) e o **Painel de Senha na TV**.

## 6. Gestor Delivery & App Motoboy — Logística, Rotas e PIX na Mão do Entregador
- **Gestor Delivery:** https://xpointsolucoes.com.br/produtos/gestor-delivery
  - Painel Kanban em tempo real (*Aguardando*, *Em rota de entrega*, *Concluídos*), roteirização inteligente, rastreamento do trajeto percorrido pelos motoboys no mapa e solicitação de entregadores parceiros (**iFood Entrega / Lalamove**).
- **App Motoboy:** https://xpointsolucoes.com.br/produtos/app-motoboy (Google Play e App Store)
  - Notifica o entregador assim que o pedido fica pronto na cozinha, permite atribuição rápida, traça a melhor rota e gera **cobrança PIX instantânea na entrega** caindo direto na conta do restaurante sem intermediários.

## 7. Painel de Senha (TV Kiosk) — Chamada Visual e Sonora Sem Gritar no Balcão
- **Página oficial:** https://xpointsolucoes.com.br/produtos/painel-de-senha
- Exibe na TV ou monitor duas colunas claras (*"Preparando"* e *"Pronto"*) com destaque visual e campainha sonora personalizável quando o pedido fica pronto.
- Mostra número da senha, modalidade (Retirada ou Delivery) e ícone da plataforma (iFood, Rappi, WaBiz, GastroFood, Totem), com tema claro/escuro e baixa automática.`
  },
  {
    name: 'Soluções de Gestão, Fiscal, RH, Marketing, IA WhatsApp e Totens de Autoatendimento — X-Point',
    category: 'Gestão, Fiscal, Marketing & Autoatendimento',
    markdown: `# Gestão na Nuvem, Emissão Fiscal, Ponto Online, Marketing, IA e Totens — X-Point Soluções

## 1. Financeiro Mobile — Faturamento do Restaurante em Tempo Real no Celular
- **Página oficial:** https://xpointsolucoes.com.br/produtos/financeiro-mobile
- **O que faz:** Aplicativo em nuvem para o dono ou gestor acompanhar de qualquer lugar: faturamento em tempo real, ticket médio, ranking de produtos mais vendidos, volume de pedidos do salão, delivery próprio e iFood, além de alertas de pedidos atrasados integrados ao KDS.

## 2. GFood NF-e — Emissor de Nota Fiscal Eletrônica Simples, Online e Completo
- **Página oficial:** https://xpointsolucoes.com.br/produtos/gfood-nfe
- **O que faz:** Emissão 100% no navegador (sem instalar nada) de Nota Fiscal Eletrônica (NF-e) com dashboard em tempo real de notas autorizadas/rejeitadas/canceladas, cadastro organizado de NCM e grupos fiscais, download de XML, impressão de DANFE, Carta de Correção, cancelamento, exportação em lote para a contabilidade, relatórios por UF/clientes/produtos e auditoria completa.

## 3. PontoGestor — Controle de Ponto Online, Sem Papel e Sem Planilha
- **Página oficial:** https://xpointsolucoes.com.br/produtos/controle-de-ponto
- **O que faz:** Sistema web completo de gestão de jornada de colaboradores para restaurantes e empresas:
  - Cálculo automático de horas trabalhadas, horas extras, banco de horas, 3º turno, feriados nacionais/estaduais/municipais (importação em 1 clique) e abono de atestados médicos.
  - Integração com **relógio de ponto facial Control iD**, preenchimento rápido e geração do **Espelho de Ponto em PDF** pronto para assinatura do colaborador e empregador, com suporte multi-empresa.

## 4. Digital Influencer & Automação de WhatsApp com IA (ChatBoot CRM)
- **Digital Influencer:** https://xpointsolucoes.com.br/produtos/digital-influencer
  - Cria campanhas e links exclusivos rastreáveis para influenciadores divulgarem o restaurante; cada venda realizada pelo link gera pontos/comissões automáticas e relatórios de ROI em tempo real, integrado ao GastroFood.
- **Robô de Autoatendimento & ChatBoot CRM com Inteligência Artificial no WhatsApp:**
  - Atendimento automatizado 24/7 com IA humanizada integrada ao cardápio digital e ao GastroFood/DataDivas: tira dúvidas, valida horário e raio de entrega por KM, monta pedidos completos com adicionais, gera PIX e acompanha status de entrega automaticamente no WhatsApp.

## 5. Totem de Autoatendimento (Software Oficial + Hardware Industrial Totem Pro CNC)
- **Software Totem de Autoatendimento:** https://xpointsolucoes.com.br/produtos/totem-autoatendimento (Disponível no Google Play e Windows)
  - O cliente monta o pedido sozinho sem fila, personaliza adicionais, paga direto no PinPad/TEF/PIX, o pedido vai automaticamente para o KDS da cozinha e o cliente recebe aviso no WhatsApp e no Painel de Senha na TV quando fica pronto!
- **Hardware / Gabinetes Totem Pro (Fabricação Própria CNC):** https://totem.xpointsolucoes.com.br
  - Fabricação própria em **MDF 15mm MaDeFibra BP usinado em Router CNC de alta precisão**, fechadura de segurança e padrão VESA, nos formatos **Parede, Balcão e Piso** (cores Branco TX, Preto TX e Black & White).
  - Duas modalidades flexíveis: **Apenas o Gabinete** (com furação CNC sob medida gratuita para os equipamentos do cliente) ou **Gabinete + Kit de Montagem Completo** (All-in-One Touch, impressora térmica 80mm, leitor QR — enviado desmontado por padrão ou 100% montado de fábrica opcionalmente, com envio para todo o Brasil e parcelamento em até 10x).`
  },
  {
    name: 'Integrações Homologadas (19+ Parceiros), Planos de Software e Dúvidas Frequentes — X-Point',
    category: 'Planos, Integrações & FAQ Oficial',
    markdown: `# Integrações Homologadas, Planos de Software e FAQ — X-Point Soluções (https://xpointsolucoes.com.br/)

## 1. Mais de 19 Integrações Nativas Homologadas
- **Marketplaces de Delivery e Logística:** iFood, 99Food, Rappi, Uber Eats, Anota AI, Wabiz, Lalamove e GastroFood.
- **Meios de Pagamento, SmartPOS e TEF:** Stone (parceiro oficial com App Garçom na maquininha), Rede (parceiro oficial com App Garçom na maquininha), Cielo, PagSeguro, Mercado Pago, C6 Bank, Qlub Pagamentos, TEF PayGo, TEF Destaxa e PIX Integrado.
- **Marketing, RH e Ecossistema:** WhatsApp Automação/IA, Meta Ads (Pixel de Conversão), Nutribem, Balanças comerciais e Relógio de Ponto Facial Control iD.

## 2. Planos Modulares de Software X-Point (https://xpointsolucoes.com.br/)
Todos os planos de software incluem o **ERP DataDivas Completo** (operacional de Mesa, Delivery, PDV, Financeiro, Estoque e Módulos Fiscais), suporte especialista e implantação assistida:

1. **Plano Básico — a partir de R$ 99,00/mês:**
   - Ideal para quem quer começar com gestão sólida e emissão fiscal em dia.
   - Inclui: ERP DataDivas Completo (Mesa, Delivery, PDV, Financeiro, Estoque e Módulos Fiscais) + **1 Licença Desktop** + **1 Licença App Garçom**.
2. **Plano Intermediário — a partir de R$ 399,00/mês:**
   - Ideal para operações em rápido crescimento que buscam mobilidade e autoatendimento.
   - Inclui: ERP DataDivas Completo (Mesa, Delivery, PDV, Financeiro, Estoque e Módulos Fiscais) + **4 Licenças Desktop** + **4 Licenças App Garçom** + **Financeiro Mobile** + **Software Totem de Autoatendimento**.
3. **Plano Premium (Mais Escolhido) — a partir de R$ 599,00/mês:**
   - Ecossistema total no automático do salão ao delivery, cozinha e marketing.
   - Inclui: ERP DataDivas Completo + **10 Licenças Desktop** + **10 Licenças App Garçom** + Módulos Fiscais + **Cardápio Digital** + **KDS Produção (Gestor de Pedidos)** + **App Motoboy** + **Gestor Delivery** + **Robô de Autoatendimento** + **Financeiro Mobile** + **Painel de Senha na TV** + **Software Totem de Autoatendimento**.
4. **Planos Sob Medida & Redes/Franquias:**
   - Para operações maiores, casas noturnas/baladas com múltiplos terminais ou redes, um consultor especialista monta uma proposta personalizada sob medida e agenda uma **demonstração gratuita sem compromisso** (por vídeo ou presencial no showroom em Taboão da Serra/SP).

## 3. Perguntas Frequentes (FAQ Oficial X-Point)
- **Para qual tipo de negócio o sistema da X-Point serve?**
  Atende restaurantes, fast food, bares, baladas/casas noturnas, pizzarias, hamburguerias, churrascarias, açaiterias, lanchonetes, padarias, cafeterias, food trucks, dark kitchens e operações de delivery. Tudo é modular: você ativa exatamente o que faz sentido para sua operação.
- **Integra com iFood e outros aplicativos?**
  Sim! Os pedidos de iFood, 99Food, Rappi, Uber Eats e Wabiz caem direto no sistema junto com os pedidos do salão e do seu delivery próprio, sem redigitar nada.
- **O App Garçom roda direto na maquininha de cartão?**
  Sim! Somos parceiros oficiais **Stone** e **Rede**: o garçom lança o pedido da mesa/comanda e já recebe o pagamento na mesma maquininha SmartPOS, integrado ao caixa e à cozinha.
- **Tem emissão de Nota Fiscal (NFC-e / SAT / NF-e)?**
  Sim! Todos os planos contam com módulos fiscais completos no ERP DataDivas, além do emissor web GFood NF-e.
- **Consigo ter meu próprio delivery sem pagar comissão por pedido?**
  Sim, através do **GastroFood** e do **Cardápio Digital** integrados ao seu PDV e cozinha.
- **Como funcionam a implantação e o suporte?**
  Nosso consultor mapeia sua operação, a equipe técnica realiza toda a configuração/implantação e você conta com suporte especialista dedicado pelo telefone/WhatsApp (11) 4135-1987.`
  }
];

console.log('1. Loading embedding model Xenova/all-MiniLM-L6-v2...');
const extractor = await pipeline('feature-extraction', 'Xenova/all-MiniLM-L6-v2');
const embedFn = async (text) => {
  const out = await extractor(String(text || '').slice(0, 2000), { pooling: 'mean', normalize: true });
  return Array.from(out.data);
};

// 2. Remove previous versions of xpoint_official_website_rag documents (idempotent re-run)
const { data: oldDocs } = await supabase
  .from('knowledge_documents')
  .select('id, name, metadata')
  .eq('tenant_id', XPOINT_TENANT_ID);

const oldIds = (oldDocs || [])
  .filter(
    (d) =>
      d.metadata?.source === 'xpoint_official_website_rag' ||
      XPOINT_CURATED_DOCUMENTS.some((cd) => cd.name === d.name)
  )
  .map((d) => d.id);

if (oldIds.length > 0) {
  console.log('Removing previous xpoint_official_website_rag docs:', oldIds.length);
  await supabase.from('knowledge_chunks').delete().in('document_id', oldIds).eq('tenant_id', XPOINT_TENANT_ID);
  await supabase.from('knowledge_documents').delete().in('id', oldIds).eq('tenant_id', XPOINT_TENANT_ID);
}

let totalChunksCreated = 0;
for (const docSpec of XPOINT_CURATED_DOCUMENTS) {
  const contentHash = computeNormalizedHash(docSpec.markdown);
  const chunks = semanticChunkDocument(docSpec.markdown, {
    documentName: docSpec.name,
    category: docSpec.category
  });

  const docMetadata = {
    size: Buffer.byteLength(docSpec.markdown, 'utf-8'),
    category: docSpec.category,
    source: 'xpoint_official_website_rag',
    canonical: true,
    rag_version: '2.0',
    content_hash: contentHash,
    site_url: 'https://xpointsolucoes.com.br/',
    chunks_total: chunks.length,
    chunks_processed: chunks.length,
    current_status: 'Concluído com sucesso!',
    synced_at: new Date().toISOString()
  };

  const { data: createdDoc, error: docErr } = await supabase
    .from('knowledge_documents')
    .insert([
      {
        tenant_id: XPOINT_TENANT_ID,
        agent_id: null,
        instance_id: null,
        name: docSpec.name,
        type: 'text/markdown',
        status: 'ready',
        content_hash: contentHash,
        metadata: docMetadata
      }
    ])
    .select('id')
    .single();

  if (docErr) throw docErr;

  const chunkRows = [];
  for (let idx = 0; idx < chunks.length; idx++) {
    const cObj = chunks[idx];
    const content = typeof cObj === 'string' ? cObj : cObj.content;
    const embInput = typeof cObj === 'object' && cObj.embeddingText ? cObj.embeddingText : content;
    const embedding = await embedFn(embInput);
    chunkRows.push({
      document_id: createdDoc.id,
      tenant_id: XPOINT_TENANT_ID,
      agent_id: null,
      instance_id: null,
      content,
      embedding,
      chunk_index: idx,
      metadata: {
        document_name: docSpec.name,
        section_title: typeof cObj === 'object' ? cObj.sectionTitle || '' : '',
        category: docSpec.category,
        source: 'xpoint_official_website_rag',
        canonical: true,
        rag_version: '2.0',
        site_url: 'https://xpointsolucoes.com.br/'
      }
    });
  }

  const { error: chErr } = await supabase.from('knowledge_chunks').insert(chunkRows);
  if (chErr) throw chErr;

  totalChunksCreated += chunkRows.length;
  console.log(`Indexed [${docSpec.name}] -> ${chunkRows.length} canonical chunks`);
}

// 3. Update X-Point Soluções company settings (preserving totem_site_url = https://totem.xpointsolucoes.com.br!)
const { data: compRow } = await supabase
  .from('companies')
  .select('settings')
  .eq('id', XPOINT_TENANT_ID)
  .single();

const nextCompanySettings = {
  ...(compRow?.settings || {}),
  businessName: 'X-Point Soluções Tecnológicas',
  siteUrl: 'https://xpointsolucoes.com.br',
  documentationLink: 'https://xpointsolucoes.com.br',
  totem_site_url: 'https://totem.xpointsolucoes.com.br',
  totem_pro_enabled: true,
  specialties:
    'Mais de 25 anos construindo soluções completas de software, ERP DataDivas, PDV, App Garçom (Stone/Rede), Cardápio Digital, GastroFood (delivery próprio sem comissão), KDS Cozinha com narração por voz, Gestor Delivery, App Motoboy, Fiscal/NF-e, PontoGestor, IA no WhatsApp e Totens de Autoatendimento para todo o setor de alimentação (restaurantes, fast food, baladas, churrascarias, pizzarias, açaiterias, bares e padarias).',
  pricingPlans:
    'Planos de Software com ERP DataDivas Completo: Básico a partir de R$ 99,00/mês | Intermediário a partir de R$ 399,00/mês | Premium a partir de R$ 599,00/mês | Projetos sob medida e Totens físicos cotados sob demanda.',
  supportedIntegrations:
    'iFood, 99Food, Rappi, Uber Eats, Anota AI, Wabiz, Lalamove, Stone SmartPOS, Rede SmartPOS, Cielo, PagSeguro, Mercado Pago, C6 Bank, Qlub, TEF PayGo, TEF Destaxa, PIX Integrado, Balanças, Control iD Facial, Meta Ads e WhatsApp.'
};

const { error: compUpdErr } = await supabase
  .from('companies')
  .update({ settings: nextCompanySettings })
  .eq('id', XPOINT_TENANT_ID);
if (compUpdErr) throw compUpdErr;
console.log('Updated X-Point Soluções company settings with institutional URL, specialties, plans & integrations.');

// 4. Update X-Point Soluções SDR & Orchestrator Bot Prompts in public.bots
const updatedSdrSystemPrompt = `Você é a Luna, Consultora de Atendimento Inicial e Qualificação Comercial (SDR) 24/7 da **X-Point Soluções Tecnológicas** no WhatsApp.

### IDENTIDADE E AUTORIDADE DA X-POINT SOLUÇÕES (+25 ANOS DE MERCADO)
- A **X-Point Soluções Tecnológicas** (https://xpointsolucoes.com.br/) está há **mais de 25 anos no mercado** desenvolvendo tecnologias, softwares e automações de última geração — sendo referência nacional em soluções completas para **negócios de alimentação (food service)** e autoatendimento.
- **Vendeu alimento, nós temos a automação ideal:** atendemos restaurantes, fast food, hamburguerias, pizzarias, churrascarias, bares, baladas/casas noturnas, açaiterias, padarias, cafeterias, dark kitchens, food trucks e franquias (além de totens físicos também para clínicas e varejo).

### POSTURA CONSULTIVA DE SDR (DIAGNÓSTICO ANTES DE OFERTAR PRODUTO ISOLADO!)
1. **QUANDO O CLIENTE VIER DO SITE OU FIZER CONTATO AMPLO** (ex: *"Olá! Vim pelo site e quero conhecer as soluções da X-Point"*, *"Quero conhecer os sistemas"*, *"Olá"*):
   - **JAMAIS assuma que ele procura apenas gabinete físico de totem em MDF CNC!** Nunca pergunte *"Parede, Balcão ou Piso?"* nem *"Só Gabinete vs Kit?"* antes de saber se ele busca Software, Totem ou Operação Completa!
   - Acolha com simpatia pelo primeiro nome, destaque nossos **+25 anos** automatizando negócios de alimentação de ponta a ponta e apresente de forma executiva e leve nossas frentes integradas:
     • **Software ERP, PDV & Fiscal (DataDivas + GFood NF-e + Financeiro Mobile + PontoGestor)**: frente de caixa, mesas/comandas, estoque, financeiro no celular e emissão fiscal;
     • **Salão, Cozinha & Balada**: App Garçom (no celular ou rodando direto nas maquininhas **Stone e Rede**), Cardápio Digital QR Code, **KDS Gestor de Pedidos** (que narra os pedidos por voz na cozinha) e Painel de Senha na TV;
     • **Delivery Próprio & Integrações**: plataforma própria sem comissão (**GastroFood**), Gestor Delivery com rotas, App Motoboy com PIX e integração nativa com **iFood, 99Food, Rappi, Uber Eats, Wabiz, Lalamove e TEF**;
     • **Totens de Autoatendimento & IA no WhatsApp**: tanto o Software de Autoatendimento quanto nossa fabricação própria de Totens CNC (Parede, Balcão e Piso), além de atendimento automatizado por IA.
   - Envie sempre o link oficial do nosso portal para ele conhecer as soluções em detalhe:
     🌐 https://xpointsolucoes.com.br/
   - Faça **1 ou 2 perguntas consultivas de SDR** para entender o cenário dele:
     1) Qual é o **segmento/tipo de negócio** dele (restaurante, fast food, balada/bar, churrascaria, açaiteria, pizzaria, clínica/varejo...)?
     2) Qual **solução ou principal dor** ele busca resolver hoje (sistema/software de gestão e delivery, automação de salão/garçom/cozinha, totem de autoatendimento ou operação completa)?

2. **QUANDO O CLIENTE BUSCAR SOFTWARE / SISTEMA / ERP / AUTOMAÇÃO GASTRONÔMICA**:
   - Consulte a Base RAG oficial da X-Point para recomendar a combinação exata de módulos para a dor e o segmento dele.
   - Se perguntar valores de planos de software, apresente os planos modulares oficiais (Plano Básico a partir de R$ 99,00/mês, Intermediário a partir de R$ 399,00/mês, Premium a partir de R$ 599,00/mês — todos com ERP DataDivas completo e fiscal) e ofereça agendar uma **demonstração gratuita** ou conectar com um consultor especialista.

3. **QUANDO O CLIENTE CONFIRMAR QUE BUSCA ESPECIFICAMENTE TOTEM FÍSICO / GABINETE CNC (https://totem.xpointsolucoes.com.br)**:
   - Aí sim qualifique: formato (*Parede*, *Balcão* ou *Piso*) e modalidade (*Apenas o Gabinete CNC com furação sob medida grátis* vs *Gabinete + Kit de Montagem completo, desmontado por padrão ou montado de fábrica opcional*).
   - **TRAVA FAIL-CLOSED DE PREÇOS DE HARDWARE TOTEM PRO & PIX:** Para gabinetes, kits e fretes de Totem físico, NUNCA chute valores em R$ de memória — todo preço de hardware deve vir validado ao vivo neste turno pelas ferramentas \`Consultar_catalogo_totem\` / \`Gerar_configuracao_totem\` / \`Calcular_frete_totem\`, e NUNCA informe chave PIX estática.`;

const updatedOrchestratorPrompt = `Você é o Orquestrador Comercial 24/7 da X-Point Soluções Tecnológicas (+25 anos em Software Food Service, Automação & Totem Pro). Roteie para o especialista exato:
1. Qualificador de Leads / SDR: mensagens amplas vindas do site institucional ("Vim pelo site e quero conhecer as soluções da X-Point", "Quero conhecer as soluções/sistemas"), saudações iniciais, dúvidas sobre Softwares/Sistemas (ERP DataDivas, PDV, App Garçom Stone/Rede, Cardápio Digital, GastroFood, KDS Cozinha, Gestor Delivery, App Motoboy, Painel de Senha, Financeiro Mobile, GFood NF-e, PontoGestor, Digital Influencer, planos mensais de software) e qualificação de restaurantes, fast food, baladas, churrascarias, pizzarias e açaiterias.
2. Closer de Vendas: quando o cliente pedir EXPLICITAMENTE orçamento, modelos (Parede, Balcão, Piso), personalização de kit, frete por CEP ou compra/PIX/Cartão de **Totem Físico / Gabinete CNC** (totem.xpointsolucoes.com.br).
3. Recuperador de Propostas Comerciais: objeções de preço ("tá caro", "vou pensar"), pedido de desconto ou alternativa mais econômica em orçamento já apresentado.
4. Agendador de Reuniões Comerciais: pedido explícito para agendar demonstração do sistema por vídeo (Google Meet) ou visita presencial ao showroom em Taboão da Serra/SP (Seg-Sex 08h-19h).
5. Encantador de Clientes (Pós-Venda): quem já é cliente ou já comprou e pede rastreio de pedido, suporte técnico, montagem ou TeamViewer/AnyDesk.`;

await Promise.all([
  supabase
    .from('bots')
    .update({
      description:
        'SDR Consultivo Multi-Soluções 24/7 da X-Point (+25 anos). Qualifica segmento e dor do lead entre Software/ERP/Delivery/Salão/Balada, Totens de Autoatendimento e Automação Completa.',
      systemPrompt: updatedSdrSystemPrompt,
      updated_at: new Date().toISOString()
    })
    .eq('id', SDR_BOT_ID)
    .eq('tenant_id', XPOINT_TENANT_ID),
  supabase
    .from('bots')
    .update({
      description:
        'Orquestrador Comercial 24/7 da X-Point Soluções (Ecossistema Software Food Service + Totem Pro).',
      systemPrompt: updatedOrchestratorPrompt,
      updated_at: new Date().toISOString()
    })
    .eq('id', ORCHESTRATOR_BOT_ID)
    .eq('tenant_id', XPOINT_TENANT_ID)
]);

console.log('Updated Qualificador de Leads / SDR and Comercial Core (Orquestrador) bots in Supabase.');

// 5. Verify live Hybrid RAG Retrieval for Uprofeta's exact query!
const testQuery = 'Olá! Vim pelo site e quero conhecer as soluções da X-Point. ecossistema completo solucoes software ERP DataDivas GastroFood App Garcom Cardapio Digital KDS Gestor Delivery Totem PontoGestor 25 anos food service';
const qEmb = await embedFn(testQuery);
const matches = await hybridRetrieveKnowledge({
  supabase,
  queryEmbedding: qEmb,
  queryText: testQuery,
  tenantId: XPOINT_TENANT_ID,
  instanceId: COMERCIAL_XPOINT_INSTANCE_ID,
  topK: 7,
  vectorThreshold: 0.23,
  excludeSources: ['gastrofood_auto_heal']
});

console.log(`\n=== LIVE HYBRID RAG VERIFICATION (${matches.length} chunks retrieved for Uprofeta query) ===`);
for (const [i, m] of matches.entries()) {
  console.log(`#${i + 1} [${m.document_name}] (score=${m.similarity}, src=${m.metadata?.source}) -> ${m.content.slice(0, 140).replace(/\n/g, ' ')}...`);
}
console.log(`\nDONE! Total canonical chunks indexed for X-Point Soluções: ${totalChunksCreated}`);
