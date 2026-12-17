export interface RagOriginConversationRef {
  conversation_id: string;
  message_id?: string | null;
  client_message_id?: string | null;
  instance_id?: string | null;
  contact_id?: string | null;
  contact_name?: string | null;
  contact_phone?: string | null;
  operator_name?: string | null;
  timestamp?: string | null;
  client_question_excerpt?: string;
  human_answer_excerpt?: string;
  matched_terms?: string[];
  match_confidence?: number;
}

export interface RagAttributedSource {
  chunk_id?: string | null;
  document_id?: string | null;
  instance_id?: string | null;
  document_name?: string;
  section?: string;
  source?: string;
  similarity?: number;
  vector_similarity?: number;
  lexical_score?: number;
  shared_reply_tokens?: number;
  matched_terms?: string[];
  chunk_excerpt?: string;
  origin_references?: RagOriginConversationRef[];
}

export interface RagGroundingViolation {
  type: string;
  claimed: string;
  authorized: string[];
  description: string;
}

export interface RagGroundingAudit {
  isGrounded: boolean;
  hasContradiction: boolean;
  confidence: 'high' | 'medium' | 'ai_only' | 'warning';
  violations: RagGroundingViolation[];
}

export interface ClassifiedAiMessageOrigin {
  mode: 'rag' | 'ia_rag' | 'ia_sistema' | 'ia_only' | 'contingencia' | 'automacao';
  usedRag: boolean;
  usedTools: boolean;
  badgeLabel: string;
  shortExplanation: string;
  ragSources: RagAttributedSource[];
  toolsUsed: string[];
  groundingAudit: RagGroundingAudit | null;
}

export function classifyAiMessageOrigin(msg?: any): ClassifiedAiMessageOrigin;

export function describeRagSourceOriginType(source?: string): {
  code: string;
  label: string;
  isConversational: boolean;
};
