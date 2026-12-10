import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isFlowStartNode,
  resolveTargetHandleForNode,
  resolveEffectiveSourceHandle,
  computeAutoOptionEdgeLabel,
  connectOrReplaceFlowEdge,
  reconnectFlowEdge,
  redirectFlowEdgeTarget,
  listEligibleTargetNodes,
  describeFlowEdgeEndpoints,
  sanitizeFlowEdgesForNodes
} from './flowEdgeRedirect.mjs';

const SAMPLE_NODES = [
  {
    id: 'start-node',
    type: 'start',
    position: { x: 0, y: 0 },
    data: { label: 'Início', flowType: 'start' }
  },
  {
    id: 'group-57de',
    type: 'typebot_group',
    position: { x: 250, y: 100 },
    data: {
      id: 'group-57de',
      label: 'Opção 1.',
      blocks: [
        { id: 'blk-rodizio-1', flowType: 'send_message', label: 'Texto', text: 'RODÍZIO TRADICIONAL COMPLETO' }
      ]
    }
  },
  {
    id: 'group-8295',
    type: 'typebot_group',
    position: { x: 650, y: 240 },
    data: {
      id: 'group-8295',
      label: 'Nó de escolha.',
      blocks: [
        {
          id: 'blk-choice',
          flowType: 'buttons',
          label: 'Botão',
          text: 'O que deseja fazer agora?',
          options: ['Retornar ao menu', 'Finalizar a conversa']
        }
      ]
    }
  },
  {
    id: 'group-5b74',
    type: 'typebot_group',
    position: { x: 1080, y: 280 },
    data: {
      id: 'group-5b74',
      label: 'Finalização da conversa.',
      blocks: [
        { id: 'blk-end', flowType: 'send_message', label: 'Texto', text: 'Obrigado por entrar contato!' }
      ]
    }
  }
];

test('isFlowStartNode and resolveTargetHandleForNode block start nodes and resolve typebot_group -in handles', () => {
  assert.equal(isFlowStartNode(SAMPLE_NODES[0]), true);
  assert.equal(isFlowStartNode(SAMPLE_NODES[1]), false);

  assert.equal(resolveTargetHandleForNode(SAMPLE_NODES[0]), null);
  assert.equal(resolveTargetHandleForNode(SAMPLE_NODES[3]), 'group-5b74-in');
  assert.equal(resolveTargetHandleForNode({ id: 'legacy-1', type: 'custom', data: { flowType: 'ask' } }), undefined);

  assert.equal(resolveEffectiveSourceHandle(SAMPLE_NODES[1], null), 'blk-rodizio-1');
  assert.equal(computeAutoOptionEdgeLabel('group-8295', 'blk-choice-opt-1', SAMPLE_NODES), '2 - Finalizar a conversa');
});

test('connectOrReplaceFlowEdge replaces existing outgoing arrow from Opção 1 when connecting directly to Finalização da conversa', () => {
  const initialEdges = [
    {
      id: 'e-op1-to-choice',
      source: 'group-57de',
      sourceHandle: 'blk-rodizio-1',
      target: 'group-8295',
      targetHandle: 'group-8295-in',
      type: 'smoothstep',
      animated: true
    },
    {
      id: 'e-choice-opt1-to-end',
      source: 'group-8295',
      sourceHandle: 'blk-choice-opt-1',
      target: 'group-5b74',
      targetHandle: 'group-5b74-in',
      label: '2 - Finalizar a conversa',
      type: 'smoothstep',
      animated: true
    }
  ];

  // User drags new wire from Opção 1 handle straight to Finalização da conversa
  const nextEdges = connectOrReplaceFlowEdge(
    initialEdges,
    {
      source: 'group-57de',
      sourceHandle: 'blk-rodizio-1',
      target: 'group-5b74',
      targetHandle: 'group-5b74-in'
    },
    SAMPLE_NODES
  );

  assert.equal(nextEdges.length, 2, 'Should replace old outgoing edge instead of creating duplicate');
  const op1Edges = nextEdges.filter((e) => e.source === 'group-57de');
  assert.equal(op1Edges.length, 1);
  assert.equal(op1Edges[0].target, 'group-5b74');
  assert.equal(op1Edges[0].targetHandle, 'group-5b74-in');
  // Unrelated edges stay untouched
  assert.ok(nextEdges.some((e) => e.id === 'e-choice-opt1-to-end'));
});

test('connectOrReplaceFlowEdge also replaces legacy outgoing edge without explicit sourceHandle and blocks targeting start node', () => {
  const legacyEdges = [
    {
      id: 'e-legacy-op1',
      source: 'group-57de',
      target: 'group-8295',
      targetHandle: 'group-8295-in'
    }
  ];

  // Attempt targeting start node -> ignored safely
  const blockedAttempt = connectOrReplaceFlowEdge(
    legacyEdges,
    { source: 'group-57de', sourceHandle: 'blk-rodizio-1', target: 'start-node' },
    SAMPLE_NODES
  );
  assert.deepEqual(blockedAttempt, legacyEdges);

  // Valid replacement onto group-5b74
  const replaced = connectOrReplaceFlowEdge(
    legacyEdges,
    { source: 'group-57de', sourceHandle: 'blk-rodizio-1', target: 'group-5b74' },
    SAMPLE_NODES
  );
  assert.equal(replaced.length, 1);
  assert.equal(replaced[0].target, 'group-5b74');
  assert.equal(replaced[0].targetHandle, 'group-5b74-in');
});

test('reconnectFlowEdge drags arrowhead from Nó de escolha to Finalização da conversa while preserving style and updating labels accurately', () => {
  const oldArrow = {
    id: 'e-op1-to-choice',
    source: 'group-57de',
    sourceHandle: 'blk-rodizio-1',
    target: 'group-8295',
    targetHandle: 'group-8295-in',
    type: 'smoothstep',
    animated: true,
    style: { stroke: '#818cf8', strokeWidth: 3 }
  };
  const buttonArrow = {
    id: 'e-btn-1',
    source: 'group-8295',
    sourceHandle: 'blk-choice-opt-0',
    target: 'group-57de',
    targetHandle: 'group-57de-in',
    label: '1 - Retornar ao menu',
    type: 'smoothstep',
    animated: true
  };

  const reconnected = reconnectFlowEdge(
    [oldArrow, buttonArrow],
    oldArrow,
    {
      source: 'group-57de',
      sourceHandle: 'blk-rodizio-1',
      target: 'group-5b74',
      targetHandle: null
    },
    SAMPLE_NODES
  );

  assert.equal(reconnected.length, 2);
  const updated = reconnected.find((e) => e.source === 'group-57de');
  assert.equal(updated.target, 'group-5b74');
  assert.equal(updated.targetHandle, 'group-5b74-in');
  assert.deepEqual(updated.style, { stroke: '#818cf8', strokeWidth: 3 });

  // Moving source end of an edge onto option 1 updates its option label and removes any displaced edge on that handle
  const movedSource = reconnectFlowEdge(
    reconnected,
    updated,
    {
      source: 'group-8295',
      sourceHandle: 'blk-choice-opt-0',
      target: 'group-5b74',
      targetHandle: 'group-5b74-in'
    },
    SAMPLE_NODES
  );
  assert.equal(movedSource.length, 1, 'Displaced edge on blk-choice-opt-0 must be replaced cleanly');
  assert.equal(movedSource[0].target, 'group-5b74');
  assert.equal(movedSource[0].label, '1 - Retornar ao menu');
});

test('redirectFlowEdgeTarget, listEligibleTargetNodes, and describeFlowEdgeEndpoints power 1-click arrow target change UI', () => {
  const initialEdges = [
    {
      id: 'e-op1-to-choice',
      source: 'group-57de',
      sourceHandle: 'blk-rodizio-1',
      target: 'group-8295',
      targetHandle: 'group-8295-in'
    }
  ];

  const descBefore = describeFlowEdgeEndpoints(initialEdges[0], SAMPLE_NODES);
  assert.equal(descBefore.sourceLabel, 'Opção 1.');
  assert.equal(descBefore.targetLabel, 'Nó de escolha.');

  const targets = listEligibleTargetNodes(SAMPLE_NODES, initialEdges[0]);
  // Excludes start-node, includes group-8295 (current), group-5b74, group-57de
  assert.equal(targets.some((t) => t.id === 'start-node'), false);
  const endCandidate = targets.find((t) => t.id === 'group-5b74');
  assert.ok(endCandidate);
  assert.equal(endCandidate.label, 'Finalização da conversa.');
  assert.equal(endCandidate.shortHash, '#5b74');
  assert.equal(endCandidate.isCurrentTarget, false);

  const currentCandidate = targets.find((t) => t.id === 'group-8295');
  assert.equal(currentCandidate?.isCurrentTarget, true);

  const redirected = redirectFlowEdgeTarget(initialEdges, 'e-op1-to-choice', 'group-5b74', SAMPLE_NODES);
  assert.equal(redirected[0].target, 'group-5b74');
  assert.equal(redirected[0].targetHandle, 'group-5b74-in');
});

test('isFlowStartNode detects imported Typebot start group and sanitizeFlowEdgesForNodes migrates or prunes orphan handles', () => {
  const importedTypebotStartGroup = {
    id: 'ev-abc99',
    type: 'typebot_group',
    data: {
      id: 'ev-abc99',
      label: 'Eventos Gesto Iniciador',
      blocks: [{ id: 'ev-abc99-block', flowType: 'start', label: 'Início' }]
    }
  };
  assert.equal(isFlowStartNode(importedTypebotStartGroup), true);

  // Grupo tinha 1 bloco (blk-1) conectado a group-5b74; usuário adicionou blk-2 no final de group-57de
  const nodesAfterAppend = [
    importedTypebotStartGroup,
    {
      id: 'group-57de',
      type: 'typebot_group',
      data: {
        label: 'Opção 1.',
        blocks: [
          { id: 'blk-1', flowType: 'send_message', text: 'Parte 1' },
          { id: 'blk-2', flowType: 'send_message', text: 'Parte 2' }
        ]
      }
    },
    SAMPLE_NODES[3]
  ];

  const staleEdges = [
    // Seta antiga saía de blk-1 (que agora é bloco intermediário, enquanto blk-2 é o último bloco do grupo)
    { id: 'e-1', source: 'group-57de', sourceHandle: 'blk-1', target: 'group-5b74', targetHandle: 'group-5b74-in' },
    // Seta fantasma de botão cujo bloco foi excluído do grupo
    { id: 'e-ghost', source: 'group-57de', sourceHandle: 'deleted-btn-opt-0', target: 'group-5b74', targetHandle: 'group-5b74-in' },
    // Seta apontando para nó inexistente
    { id: 'e-dead-target', source: 'group-57de', sourceHandle: 'blk-2', target: 'group-removed', targetHandle: 'group-removed-in' }
  ];

  const cleanEdges = sanitizeFlowEdgesForNodes(nodesAfterAppend, staleEdges);
  assert.equal(cleanEdges.length, 1);
  assert.equal(cleanEdges[0].source, 'group-57de');
  assert.equal(cleanEdges[0].sourceHandle, 'blk-2', 'Deve migrar a saída sequencial do grupo para o novo último bloco blk-2');
  assert.equal(cleanEdges[0].target, 'group-5b74');
});
