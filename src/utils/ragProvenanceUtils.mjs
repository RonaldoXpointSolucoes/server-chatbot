/**
 * Utilitários puros de classificação, formatação e auditoria visual da origem
 * das respostas da IA (Apenas IA vs Base RAG vs IA + RAG vs IA + Sistema) e de suas conversas de origem.
 */

export function classifyAiMessageOrigin(msg = {}) {
  const payload = msg?.payload || msg?.raw_payload || {};
  const rawSource = typeof payload.response_source === 'string' ? payload.response_source.trim() : '';
  const ragSources = Array.isArray(payload.rag_sources) ? payload.rag_sources : [];
  const toolsUsed = Array.isArray(payload.tools_used) ? payload.tools_used : [];
  const groundingAudit = payload.grounding_audit && typeof payload.grounding_audit === 'object'
    ? payload.grounding_audit
    : null;

  if (rawSource === 'Contingência') {
    return {
      mode: 'contingencia',
      usedRag: false,
      usedTools: toolsUsed.length > 0,
      badgeLabel: 'Contingência',
      shortExplanation: 'Mensagem automática de contingência operacional (sem consulta ao banco RAG).',
      ragSources,
      toolsUsed,
      groundingAudit
    };
  }

  if (rawSource === 'RAG' || (ragSources.length > 0 && !rawSource)) {
    return {
      mode: 'rag',
      usedRag: true,
      usedTools: toolsUsed.length > 0,
      badgeLabel: 'Base RAG',
      shortExplanation: 'Resposta fundamentada diretamente em regras/fatos salvos na Base de Conhecimento RAG.',
      ragSources,
      toolsUsed,
      groundingAudit
    };
  }

  if (rawSource === 'IA + RAG') {
    return {
      mode: 'ia_rag',
      usedRag: true,
      usedTools: toolsUsed.length > 0,
      badgeLabel: 'IA + Base RAG',
      shortExplanation: 'Resposta montada combinando fatos da Base de Conhecimento RAG com raciocínio contextual / sistema.',
      ragSources,
      toolsUsed,
      groundingAudit
    };
  }

  if (rawSource === 'IA + Sistema' || (toolsUsed.length > 0 && ragSources.length === 0)) {
    return {
      mode: 'ia_sistema',
      usedRag: false,
      usedTools: true,
      badgeLabel: 'IA + Sistema',
      shortExplanation: 'Resposta gerada com dados consultados ao vivo nas APIs/ferramentas do sistema (sem trecho textual do RAG).',
      ragSources,
      toolsUsed,
      groundingAudit
    };
  }

  if (msg?.sender === 'automation' && !rawSource) {
    return {
      mode: 'automacao',
      usedRag: false,
      usedTools: false,
      badgeLabel: 'Automação',
      shortExplanation: 'Disparo automático de fluxo/sistema (sem uso do banco RAG).',
      ragSources,
      toolsUsed,
      groundingAudit
    };
  }

  return {
    mode: 'ia_only',
    usedRag: false,
    usedTools: false,
    badgeLabel: 'Apenas IA',
    shortExplanation: 'Definido automaticamente pela Inteligência Artificial (conversa geral, sem trecho acionado do banco RAG).',
    ragSources,
    toolsUsed,
    groundingAudit
  };
}

export function describeRagSourceOriginType(source = '') {
  const clean = String(source || '').trim().toLowerCase();
  if (clean === 'inbox_deep_analyzer') {
    return {
      code: 'inbox_deep_analyzer',
      label: 'Playbook Humano da Caixa (Conversas Sincronizadas)',
      isConversational: true
    };
  }
  if (clean === 'auto-rag-trainer') {
    return {
      code: 'auto-rag-trainer',
      label: 'Auto-Aprendizado de Conversa Real (Atendente Humano)',
      isConversational: true
    };
  }
  if (clean === 'totem_pro_catalog_sync') {
    return {
      code: 'totem_pro_catalog_sync',
      label: 'Catálogo Oficial Ao Vivo (API Totem Pro)',
      isConversational: false
    };
  }
  if (clean === 'corrections_system') {
    return {
      code: 'corrections_system',
      label: 'Correção Manual de Raciocínio (Treinamento Operador)',
      isConversational: false
    };
  }
  if (clean === 'gastrofood_auto_heal' || clean === 'menu_sync') {
    return {
      code: clean,
      label: 'Cardápio Digital Sincronizado (ERP)',
      isConversational: false
    };
  }
  return {
    code: clean || 'manual_doc',
    label: 'Documento Oficial da Base de Conhecimento',
    isConversational: false
  };
}
