-- Migration: Ensure public.contact_notes is published in supabase_realtime
-- Prevents multiplexed Realtime channels from failing with "Unable to subscribe to changes"
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime'
      AND schemaname = 'public'
      AND tablename = 'contact_notes'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.contact_notes;
  END IF;
END $$;
