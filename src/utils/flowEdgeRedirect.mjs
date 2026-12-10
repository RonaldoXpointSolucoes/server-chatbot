/**
 * Helpers puros para redirecionamento, reconexão (drag da ponta da seta),
 * substituição automática 1:1 de saída e seleção rápida de destino no FlowBuilder (Typebot).
 */

const DEFAULT_EDGE_COLOR = '#818cf8';
const MULTI_PORT_BLOCK_TYPES = new Set(['condition', 'buttons', 'pic_choice', 'cards', 'poll', 'ab_test']);

export function isFlowStartNode(node) {
  if (!node || typeof node !== 'object') return false;
  const idStr = String(node.id || '').toLowerCase();
  const labelStr = String(node.data?.label || '').toLowerCase();
  if (
    node.type === 'start' ||
    node.data?.flowType === 'start' ||
    idStr.startsWith('start') ||
    (node.type !== 'typebot_group' && node.type !== 'group' && labelStr.includes('início'))
  ) {
    return true;
  }

  // Grupo de Início importado do Typebot (ex: "Eventos Gesto Iniciador" contendo apenas o bloco start)
  const blocks = Array.isArray(node.data?.blocks) ? node.data.blocks : [];
  if (blocks.length > 0 && blocks.every((b) => b?.flowType === 'start' || String(b?.label || '').trim().toLowerCase() === 'início')) {
    return true;
  }

  return false;
}

/**
 * Resolve o `targetHandle` correto para um nó de destino (`group-xyz-in` em painéis Typebot,
 * `undefined` em CustomNode legado, e `null` para nós de Início que não recebem entrada).
 */
export function resolveTargetHandleForNode(targetNode, explicitHandle = null) {
  if (!targetNode || isFlowStartNode(targetNode)) return null;
  if (explicitHandle && typeof explicitHandle === 'string' && explicitHandle.trim()) {
    return explicitHandle.trim();
  }
  if (targetNode.type === 'typebot_group' || targetNode.type === 'group') {
    return `${targetNode.id}-in`;
  }
  return undefined;
}

/**
 * Resolve o `sourceHandle` efetivo de um nó (normalizando arestas legadas sem `sourceHandle`
 * para o último bloco do grupo, igual ao `loadFlow`).
 */
export function resolveEffectiveSourceHandle(sourceNode, rawSourceHandle = null) {
  if (rawSourceHandle && typeof rawSourceHandle === 'string' && rawSourceHandle.trim()) {
    return rawSourceHandle.trim();
  }
  if (sourceNode && (sourceNode.type === 'typebot_group' || sourceNode.type === 'group')) {
    const blocks = Array.isArray(sourceNode.data?.blocks) ? sourceNode.data.blocks : [];
    const lastBlock = blocks.length > 0 ? blocks[blocks.length - 1] : null;
    if (lastBlock?.id && !MULTI_PORT_BLOCK_TYPES.has(lastBlock.flowType)) {
      return String(lastBlock.id);
    }
  }
  return '';
}

/**
 * Gera automaticamente o rótulo de opção quando a saída vem de um botão/enquete (`<blockId>-opt-<idx>`).
 */
export function computeAutoOptionEdgeLabel(sourceNodeId, sourceHandle, nodes = []) {
  if (!sourceNodeId || !sourceHandle || typeof sourceHandle !== 'string' || !sourceHandle.includes('-opt-')) {
    return undefined;
  }
  const [blkId, optIdxStr] = sourceHandle.split('-opt-');
  const optIdx = parseInt(optIdxStr, 10);
  if (!Number.isFinite(optIdx) || optIdx < 0) return undefined;

  const sNode = (nodes || []).find((n) => n?.id === sourceNodeId);
  const blocks = Array.isArray(sNode?.data?.blocks) ? sNode.data.blocks : [];
  const blk = blocks.find((b) => b?.id === blkId);
  if (!blk || !Array.isArray(blk.options) || blk.options[optIdx] === undefined) {
    return undefined;
  }

  const rawOpt = blk.options[optIdx];
  const optText = typeof rawOpt === 'string' ? rawOpt : (rawOpt?.label || rawOpt?.title || '');
  if (!optText) return undefined;
  return /^\d+\s*[-.]/.test(optText) ? optText : `${optIdx + 1} - ${optText}`;
}

function isSameOutgoingPort(edge, sourceId, effectiveSourceHandle, nodes) {
  if (!edge || edge.source !== sourceId) return false;
  const sourceNode = (nodes || []).find((n) => n?.id === sourceId) || null;
  const existingEffHandle = resolveEffectiveSourceHandle(sourceNode, edge.sourceHandle);
  return existingEffHandle === effectiveSourceHandle;
}

function buildEdgeId(source, sourceHandle, target) {
  const handlePart = sourceHandle ? `-${sourceHandle}` : '';
  return `xy-edge__${source}${handlePart}-${target}`;
}

/**
 * Conecta uma nova seta ou SUBSTITUI automaticamente a seta existente que saía da mesma porta (`source + sourceHandle`),
 * permitindo redirecionar "Opção 1" para "Finalização da Conversa" sem apagar o bloco anterior.
 */
export function connectOrReplaceFlowEdge(edges = [], connection = {}, nodes = []) {
  if (!connection?.source || !connection?.target) return edges;

  const targetNode = (nodes || []).find((n) => n?.id === connection.target);
  if (targetNode && isFlowStartNode(targetNode)) return edges;

  const resolvedTargetHandle = targetNode
    ? resolveTargetHandleForNode(targetNode, connection.targetHandle)
    : (connection.targetHandle || undefined);
  if (resolvedTargetHandle === null) return edges;

  const sourceNode = (nodes || []).find((n) => n?.id === connection.source) || null;
  const effectiveSourceHandle = resolveEffectiveSourceHandle(sourceNode, connection.sourceHandle);

  const displaced = (edges || []).find((e) =>
    isSameOutgoingPort(e, connection.source, effectiveSourceHandle, nodes)
  );
  const filteredEdges = (edges || []).filter(
    (e) => !isSameOutgoingPort(e, connection.source, effectiveSourceHandle, nodes)
  );

  const autoLabel =
    connection.label ||
    computeAutoOptionEdgeLabel(connection.source, effectiveSourceHandle, nodes) ||
    (!effectiveSourceHandle.includes('-opt-') ? undefined : displaced?.label);

  const strokeColor = displaced?.style?.stroke || DEFAULT_EDGE_COLOR;
  const nextEdge = {
    ...(displaced ? { style: displaced.style, markerEnd: displaced.markerEnd } : {}),
    id: buildEdgeId(connection.source, effectiveSourceHandle, connection.target),
    source: connection.source,
    ...(effectiveSourceHandle ? { sourceHandle: effectiveSourceHandle } : {}),
    target: connection.target,
    ...(resolvedTargetHandle ? { targetHandle: resolvedTargetHandle } : {}),
    ...(autoLabel ? { label: autoLabel } : {}),
    type: displaced?.type || 'smoothstep',
    animated: displaced?.animated !== undefined ? displaced.animated : true,
    style: displaced?.style || { stroke: strokeColor, strokeWidth: 3 },
    markerEnd: displaced?.markerEnd || {
      type: 'arrowclosed',
      width: 15,
      height: 15,
      color: strokeColor
    }
  };

  return [...filteredEdges, nextEdge];
}

/**
 * Reconecta uma seta existente quando o usuário arrasta sua ponta (destino ou origem) para outro bloco.
 */
export function reconnectFlowEdge(edges = [], oldEdge = null, newConnection = {}, nodes = []) {
  if (!oldEdge?.id || !newConnection?.source || !newConnection?.target) return edges;

  const targetNode = (nodes || []).find((n) => n?.id === newConnection.target);
  if (targetNode && isFlowStartNode(targetNode)) return edges;

  const resolvedTargetHandle = targetNode
    ? resolveTargetHandleForNode(targetNode, newConnection.targetHandle)
    : (newConnection.targetHandle || undefined);
  if (resolvedTargetHandle === null) return edges;

  const sourceNode = (nodes || []).find((n) => n?.id === newConnection.source) || null;
  const effectiveSourceHandle = resolveEffectiveSourceHandle(sourceNode, newConnection.sourceHandle);

  const oldSourceNode = (nodes || []).find((n) => n?.id === oldEdge.source) || null;
  const oldEffectiveHandle = resolveEffectiveSourceHandle(oldSourceNode, oldEdge.sourceHandle);
  const sourcePortChanged =
    oldEdge.source !== newConnection.source || oldEffectiveHandle !== effectiveSourceHandle;

  let nextLabel = oldEdge.label;
  if (sourcePortChanged) {
    nextLabel = computeAutoOptionEdgeLabel(newConnection.source, effectiveSourceHandle, nodes);
  }

  // Remove a própria seta antiga + eventual seta que já ocupava a nova porta de saída
  const cleaned = (edges || []).filter((e) => {
    if (e.id === oldEdge.id) return false;
    if (isSameOutgoingPort(e, newConnection.source, effectiveSourceHandle, nodes)) return false;
    return true;
  });

  const strokeColor = oldEdge.style?.stroke || DEFAULT_EDGE_COLOR;
  const updatedEdge = {
    ...oldEdge,
    id: buildEdgeId(newConnection.source, effectiveSourceHandle, newConnection.target),
    source: newConnection.source,
    ...(effectiveSourceHandle ? { sourceHandle: effectiveSourceHandle } : {}),
    target: newConnection.target,
    ...(resolvedTargetHandle ? { targetHandle: resolvedTargetHandle } : {}),
    type: oldEdge.type || 'smoothstep',
    animated: oldEdge.animated !== undefined ? oldEdge.animated : true,
    style: oldEdge.style || { stroke: strokeColor, strokeWidth: 3 },
    markerEnd: oldEdge.markerEnd || {
      type: 'arrowclosed',
      width: 15,
      height: 15,
      color: strokeColor
    }
  };

  if (nextLabel) {
    updatedEdge.label = nextLabel;
  } else {
    delete updatedEdge.label;
  }
  if (!effectiveSourceHandle) {
    delete updatedEdge.sourceHandle;
  }
  if (!resolvedTargetHandle) {
    delete updatedEdge.targetHandle;
  }

  return [...cleaned, updatedEdge];
}

/**
 * Altera diretamente o bloco de destino de uma seta em 1 clique pelo menu de redirecionamento.
 */
export function redirectFlowEdgeTarget(edges = [], edgeId, newTargetNodeId, nodes = []) {
  const existing = (edges || []).find((e) => e?.id === edgeId);
  if (!existing || !newTargetNodeId) return edges;
  return reconnectFlowEdge(
    edges,
    existing,
    {
      source: existing.source,
      sourceHandle: existing.sourceHandle || null,
      target: newTargetNodeId,
      targetHandle: null
    },
    nodes
  );
}

/**
 * Descreve de forma legível a origem (grupo + porta/opção) e o destino atual de uma seta.
 */
export function describeFlowEdgeEndpoints(edge, nodes = []) {
  if (!edge) {
    return { sourceLabel: 'Origem', sourceDetail: '', targetLabel: 'Destino' };
  }
  const sourceNode = (nodes || []).find((n) => n?.id === edge.source);
  const targetNode = (nodes || []).find((n) => n?.id === edge.target);

  const sourceLabel = String(sourceNode?.data?.label || sourceNode?.data?.title || edge.source || 'Origem');
  const targetLabel = String(targetNode?.data?.label || targetNode?.data?.title || edge.target || 'Destino');

  let sourceDetail = edge.label ? String(edge.label) : '';
  if (!sourceDetail && edge.sourceHandle) {
    const autoOpt = computeAutoOptionEdgeLabel(edge.source, edge.sourceHandle, nodes);
    if (autoOpt) {
      sourceDetail = autoOpt;
    } else if (String(edge.sourceHandle).endsWith('-else')) {
      sourceDetail = 'Senão';
    } else if (String(edge.sourceHandle).endsWith('-a')) {
      sourceDetail = 'Ramo A';
    } else if (String(edge.sourceHandle).endsWith('-b')) {
      sourceDetail = 'Ramo B';
    }
  }

  return {
    sourceLabel,
    sourceDetail,
    targetLabel
  };
}

/**
 * Lista todos os blocos/grupos elegíveis para receber o redirecionamento de uma seta.
 */
export function listEligibleTargetNodes(nodes = [], currentEdge = null) {
  return (nodes || [])
    .filter((n) => n && !isFlowStartNode(n))
    .map((n) => {
      const blocks = Array.isArray(n.data?.blocks) ? n.data.blocks : [];
      const firstBlock = blocks[0];
      const preview = firstBlock?.text
        ? String(firstBlock.text).replace(/\s+/g, ' ').trim().slice(0, 55)
        : (firstBlock?.label || '');
      return {
        id: n.id,
        label: String(n.data?.label || n.data?.title || 'Grupo sem título'),
        shortHash: `#${String(n.id || '').slice(-4)}`,
        blockCount: blocks.length,
        preview,
        isCurrentTarget: Boolean(currentEdge && currentEdge.target === n.id),
        isSameAsSource: Boolean(currentEdge && currentEdge.source === n.id)
      };
    });
}

function collectValidGroupHandles(groupNode) {
  const validMultiPortHandles = new Set();
  const singleOutputBlockIds = new Set();
  const blocks = Array.isArray(groupNode?.data?.blocks) ? groupNode.data.blocks : [];

  for (const blk of blocks) {
    if (!blk?.id) continue;
    const fType = blk.flowType;

    if (['buttons', 'cards', 'pic_choice', 'poll'].includes(fType)) {
      const opts = Array.isArray(blk.options) ? blk.options : ['Opção 1', 'Opção 2'];
      opts.forEach((opt, i) => {
        validMultiPortHandles.add(`${blk.id}-opt-${i}`);
        validMultiPortHandles.add(`${blk.id}-${i}`);
        if (opt && typeof opt === 'object' && opt.id) validMultiPortHandles.add(String(opt.id));
      });
      if (Array.isArray(blk.choiceItems)) {
        blk.choiceItems.forEach((ci) => {
          if (ci?.id) validMultiPortHandles.add(String(ci.id));
        });
      }
    } else if (fType === 'condition') {
      if (Array.isArray(blk.items) && blk.items.length > 0) {
        blk.items.forEach((item, idx) => {
          if (item?.id) validMultiPortHandles.add(String(item.id));
          validMultiPortHandles.add(`${blk.id}-cond-${idx}`);
        });
        validMultiPortHandles.add(`${blk.id}-else`);
      } else {
        const conds = Array.isArray(blk.conditions) ? blk.conditions : [{}, {}];
        conds.forEach((_, idx) => validMultiPortHandles.add(`${blk.id}-cond-${idx}`));
        validMultiPortHandles.add(`${blk.id}-else`);
        validMultiPortHandles.add('true');
        validMultiPortHandles.add('false');
      }
    } else if (fType === 'ab_test') {
      validMultiPortHandles.add(`${blk.id}-a`);
      validMultiPortHandles.add(`${blk.id}-b`);
    } else {
      singleOutputBlockIds.add(String(blk.id));
    }
  }

  const lastBlock = blocks.length > 0 ? blocks[blocks.length - 1] : null;
  const activeExitHandle =
    lastBlock?.id && !MULTI_PORT_BLOCK_TYPES.has(lastBlock.flowType) ? String(lastBlock.id) : null;

  return { validMultiPortHandles, singleOutputBlockIds, activeExitHandle };
}

/**
 * Higieniza e reconcilia o grafo de setas após exclusão/adição/movimentação de blocos ou antes de salvar no Supabase:
 * - Remove setas órfãs cujos blocos/opções/nós foram excluídos;
 * - Migra automaticamente a seta de saída sequencial de um grupo caso um novo bloco simples seja adicionado ao final;
 * - Garante no máximo 1 seta por porta de saída (`source + sourceHandle`), evitando rotas fantasmas no FlowEngine.
 */
export function sanitizeFlowEdgesForNodes(nodes = [], edges = [], options = {}) {
  const nodeMap = new Map((nodes || []).filter(Boolean).map((n) => [n.id, n]));
  const deletedBlockIds = new Set(Array.isArray(options?.deletedBlockIds) ? options.deletedBlockIds : []);
  const groupHandlesCache = new Map();

  const getGroupHandles = (node) => {
    if (!groupHandlesCache.has(node.id)) {
      groupHandlesCache.set(node.id, collectValidGroupHandles(node));
    }
    return groupHandlesCache.get(node.id);
  };

  const result = [];
  const occupiedOutgoingPorts = new Set();

  // Passada 1: prioriza arestas que já apontam exatamente para portas ativas atuais
  const candidates = [];
  for (const edge of edges || []) {
    if (!edge?.source || !edge?.target) continue;
    const sourceNode = nodeMap.get(edge.source);
    const targetNode = nodeMap.get(edge.target);
    if (!sourceNode || !targetNode || isFlowStartNode(targetNode)) continue;

    const rawHandle = edge.sourceHandle ? String(edge.sourceHandle).trim() : '';
    if (rawHandle) {
      let belongsToDeleted = false;
      for (const delId of deletedBlockIds) {
        if (rawHandle === delId || rawHandle.startsWith(`${delId}-`)) {
          belongsToDeleted = true;
          break;
        }
      }
      if (belongsToDeleted) continue;
    }

    if (sourceNode.type === 'typebot_group' || sourceNode.type === 'group') {
      const { validMultiPortHandles, singleOutputBlockIds, activeExitHandle } = getGroupHandles(sourceNode);

      if (rawHandle && validMultiPortHandles.has(rawHandle)) {
        candidates.push({ edge, normalizedHandle: rawHandle, migrated: false });
      } else if (activeExitHandle && rawHandle === activeExitHandle) {
        candidates.push({ edge, normalizedHandle: activeExitHandle, migrated: false });
      } else if (activeExitHandle && (!rawHandle || singleOutputBlockIds.has(rawHandle))) {
        // O bloco antigo virou bloco intermediário no mesmo grupo -> migra a saída para o novo último bloco
        candidates.push({ edge, normalizedHandle: activeExitHandle, migrated: true });
      }
      // Caso contrário: handle pertencia a bloco/opção que não existe mais neste grupo -> descartado!
    } else {
      candidates.push({ edge, normalizedHandle: rawHandle, migrated: false });
    }
  }

  // Prioriza matches diretos (migrated=false) antes de migrados (migrated=true)
  candidates.sort((a, b) => Number(a.migrated) - Number(b.migrated));

  for (const { edge, normalizedHandle } of candidates) {
    const portKey = `${edge.source}::${normalizedHandle}`;
    if (occupiedOutgoingPorts.has(portKey)) continue;
    occupiedOutgoingPorts.add(portKey);

    const targetNode = nodeMap.get(edge.target);
    const normTargetHandle = resolveTargetHandleForNode(targetNode, edge.targetHandle);
    if (normTargetHandle === null) continue;

    const nextEdge = {
      ...edge,
      ...(normalizedHandle ? { sourceHandle: normalizedHandle } : {}),
      ...(normTargetHandle ? { targetHandle: normTargetHandle } : {})
    };
    if (!normalizedHandle) delete nextEdge.sourceHandle;
    if (!normTargetHandle) delete nextEdge.targetHandle;

    result.push(nextEdge);
  }

  return result;
}
