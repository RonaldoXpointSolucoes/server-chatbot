-- Tabela de Agendamento de Mensagens WhatsApp (Disparo Programado e Horário Comercial)
CREATE TABLE IF NOT EXISTS public.scheduled_messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL,
  instance_id UUID,
  instance_name TEXT,
  conversation_id TEXT,
  contact_id TEXT,
  contact_name TEXT,
  contact_phone TEXT,
  chat_jid TEXT NOT NULL,
  message_text TEXT NOT NULL,
  media_url TEXT,
  media_type TEXT,
  media_name TEXT,
  scheduled_at TIMESTAMPTZ NOT NULL,
  business_hours_only BOOLEAN DEFAULT false,
  status TEXT NOT NULL DEFAULT 'pending',
  created_by TEXT,
  sent_at TIMESTAMPTZ,
  error_message TEXT,
  appointment_id UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_scheduled_messages_tenant_status_due
  ON public.scheduled_messages (tenant_id, status, scheduled_at);

CREATE INDEX IF NOT EXISTS idx_scheduled_messages_conversation
  ON public.scheduled_messages (tenant_id, conversation_id, status);

ALTER TABLE public.scheduled_messages ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS allow_all_scheduled_messages ON public.scheduled_messages;
CREATE POLICY allow_all_scheduled_messages ON public.scheduled_messages
  FOR ALL USING (true) WITH CHECK (true);

GRANT ALL ON TABLE public.scheduled_messages TO anon, authenticated, service_role;
NOTIFY pgrst, 'reload schema';
