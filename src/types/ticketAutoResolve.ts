export type TicketAutoResolvePreset = 'fast_food' | 'b2b_commercial' | 'topic_only' | 'custom';

export type InboxTicketAutoResolveMode = 'inherit' | 'custom' | 'disabled';

export interface InboxTicketAutoResolveOverride {
  mode: 'inherit' | 'custom' | 'disabled';
  inactivity_enabled?: boolean;
  inactivity_minutes?: number;
  topic_completion_enabled?: boolean;
  apply_inactivity_to_human_replies?: boolean;
  human_inactivity_minutes?: number;
}

export interface TicketAutoResolveConfig {
  enabled: boolean;
  preset: 'fast_food' | 'b2b_commercial' | 'topic_only' | 'custom';
  topic_completion_enabled: boolean;
  resolve_closed_store_ack: boolean;
  resolve_farewell_and_thanks: boolean;
  resolve_on_pdv_order_completed: boolean;
  inactivity_enabled: boolean;
  inactivity_minutes: number;
  apply_inactivity_to_human_replies: boolean;
  human_inactivity_minutes: number;
  pix_grace_minutes: number;
  protect_human_handoff: boolean;
  protect_delivery_bridge: boolean;
  protect_post_delivery_issues: boolean;
  unpause_ai_on_resolve: boolean;
  log_system_message: boolean;
  inbox_overrides?: Record<string, InboxTicketAutoResolveOverride>;
}

export interface TicketAutoResolveSweepItem {
  conversationId: string;
  contactId: string;
  contactName: string;
  instanceId?: string | null;
  rule: string;
  reasonLabel: string;
  idleMinutes: number;
}

export interface TicketAutoResolveSweepResponse {
  ok: boolean;
  dryRun: boolean;
  scannedCount: number;
  eligibleCount: number;
  resolvedCount: number;
  items: TicketAutoResolveSweepItem[];
  error?: string;
}

export interface ConversationResolvedBroadcastPayload {
  tenantId: string;
  conversationId: string;
  contactId: string;
  instanceId?: string | null;
  status: 'resolved';
  aiPaused?: boolean;
  rule?: string;
  reasonLabel?: string;
  resolvedAt?: string;
  systemMessage?: {
    id: string;
    conversation_id?: string;
    contact_id?: string;
    instance_id?: string | null;
    sender_type?: string;
    sender?: string;
    direction?: string;
    status?: string;
    text_content?: string;
    text?: string;
    timestamp?: string | number;
  } | null;
}

export interface CompanyDomainContext {
  name?: string | null;
  category?: string | null;
  businessType?: string | null;
  settings?: Record<string, unknown> | null;
}
