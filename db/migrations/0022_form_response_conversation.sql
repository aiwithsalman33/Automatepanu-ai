-- Up Migration
--
-- "Continue on WhatsApp": a form's thank-you screen can open a WhatsApp
-- chat with the business, with a message that carries the response's
-- reference. When that message arrives, the inbound webhook links the
-- conversation to the response (src/lib/forms/whatsapp-link.ts), so the
-- Responses tab can open the chat and the team sees which form it's about.
--
--   conversation_id     the chat the person started from the thank-you
--                       screen (NULL until then; cleared if it's deleted)
--   whatsapp_linked_at  when the reference arrived
--
-- SECURITY
--   Written by the service role only (no new grants: wacrm_app already
--   reads every column and may still update `status` only). A trigger
--   refuses a conversation from another account, like the account guard
--   on form_id in 0020.

ALTER TABLE public.form_responses
  ADD COLUMN conversation_id uuid REFERENCES public.conversations (id) ON DELETE SET NULL,
  ADD COLUMN whatsapp_linked_at timestamptz;

CREATE INDEX form_responses_conversation_idx
  ON public.form_responses (conversation_id) WHERE conversation_id IS NOT NULL;

CREATE FUNCTION public.form_response_conversation_guard() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path TO 'public'
AS $$
BEGIN
  IF NEW.conversation_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM conversations c WHERE c.id = NEW.conversation_id AND c.account_id = NEW.account_id
  ) THEN
    RAISE EXCEPTION 'form_responses.conversation_id must be a conversation of the same account' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.form_response_conversation_guard() FROM PUBLIC;

CREATE TRIGGER form_response_conversation_guard
  BEFORE INSERT OR UPDATE OF conversation_id, account_id ON public.form_responses
  FOR EACH ROW EXECUTE FUNCTION public.form_response_conversation_guard();

COMMENT ON COLUMN public.form_responses.conversation_id IS
  'WhatsApp chat started from the form''s "Continue on WhatsApp" button, linked by the reference.';

-- Down Migration

DROP TRIGGER IF EXISTS form_response_conversation_guard ON public.form_responses;
DROP FUNCTION IF EXISTS public.form_response_conversation_guard();
DROP INDEX IF EXISTS public.form_responses_conversation_idx;
ALTER TABLE public.form_responses
  DROP COLUMN IF EXISTS whatsapp_linked_at,
  DROP COLUMN IF EXISTS conversation_id;
