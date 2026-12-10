import type { Connection, Edge, Node } from '@xyflow/react';

export interface EligibleFlowTargetNode {
  id: string;
  label: string;
  shortHash: string;
  blockCount: number;
  preview: string;
  isCurrentTarget: boolean;
  isSameAsSource: boolean;
}

export interface FlowEdgeEndpointDescription {
  sourceLabel: string;
  sourceDetail: string;
  targetLabel: string;
}

export function isFlowStartNode(node: any): boolean;
export function resolveTargetHandleForNode(targetNode: any, explicitHandle?: string | null): string | null | undefined;
export function resolveEffectiveSourceHandle(sourceNode: any, rawSourceHandle?: string | null): string;
export function computeAutoOptionEdgeLabel(sourceNodeId?: string | null, sourceHandle?: string | null, nodes?: any[]): string | undefined;
export function connectOrReplaceFlowEdge(edges: Edge[], connection: Connection | Edge | Record<string, any>, nodes: Node[]): Edge[];
export function reconnectFlowEdge(edges: Edge[], oldEdge: Edge, newConnection: Connection | Record<string, any>, nodes: Node[]): Edge[];
export function redirectFlowEdgeTarget(edges: Edge[], edgeId: string, newTargetNodeId: string, nodes: Node[]): Edge[];
export function describeFlowEdgeEndpoints(edge: Edge | null | undefined, nodes: Node[]): FlowEdgeEndpointDescription;
export function listEligibleTargetNodes(nodes: Node[], currentEdge?: Edge | null): EligibleFlowTargetNode[];
export function sanitizeFlowEdgesForNodes(
  nodes: Node[],
  edges: Edge[],
  options?: { deletedBlockIds?: string[] }
): Edge[];
