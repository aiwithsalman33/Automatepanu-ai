-- Up Migration
--
-- Forms, privacy (DPDP): deleting a person's data takes their form
-- responses and uploaded files with it, whichever way the rows go.
--
--   * form_responses.contact_id: ON DELETE CASCADE (was SET NULL).
--     Deleting a contact now deletes the responses it sent, with their
--     answers, as it already does their conversations. A response
--     without a contact (no phone or email) is unaffected.
--
--   * form_file_purges: a queue of stored files whose row is gone. A
--     trigger on form_response_files adds the storage path whenever a
--     file row is deleted (one response deleted, a contact deleted, a
--     form's retention, a workspace deleted: they all cascade here). The
--     forms cron deletes the objects from storage and empties the queue,
--     so no upload outlives its row for more than a minute or so.
--
-- SECURITY
--   form_file_purges is written by the trigger (SECURITY DEFINER) and
--   read and emptied by the service role only: RLS on, no policies, no
--   grants to wacrm_app. account_id has no foreign key on purpose: a
--   workspace being deleted still queues its files.

ALTER TABLE public.form_responses
  DROP CONSTRAINT form_responses_contact_id_fkey,
  ADD CONSTRAINT form_responses_contact_id_fkey
    FOREIGN KEY (contact_id) REFERENCES public.contacts (id) ON DELETE CASCADE;

CREATE TABLE public.form_file_purges (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id    uuid NOT NULL,
  storage_path  text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  attempts      integer NOT NULL DEFAULT 0
);
CREATE INDEX form_file_purges_created_idx ON public.form_file_purges (created_at);

ALTER TABLE public.form_file_purges ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.form_file_purges FROM PUBLIC;
GRANT SELECT, UPDATE, DELETE ON public.form_file_purges TO wacrm_service;

CREATE FUNCTION public.form_file_purge_enqueue() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path TO 'public'
AS $$
BEGIN
  INSERT INTO form_file_purges (account_id, storage_path) VALUES (OLD.account_id, OLD.storage_path);
  RETURN OLD;
END;
$$;
REVOKE ALL ON FUNCTION public.form_file_purge_enqueue() FROM PUBLIC;

CREATE TRIGGER form_file_purge_enqueue
  AFTER DELETE ON public.form_response_files
  FOR EACH ROW EXECUTE FUNCTION public.form_file_purge_enqueue();

COMMENT ON TABLE public.form_file_purges IS
  'Stored form uploads whose row was deleted; the forms cron removes them from storage.';

-- Down Migration

DROP TRIGGER IF EXISTS form_file_purge_enqueue ON public.form_response_files;
DROP FUNCTION IF EXISTS public.form_file_purge_enqueue();
DROP TABLE IF EXISTS public.form_file_purges;
ALTER TABLE public.form_responses
  DROP CONSTRAINT form_responses_contact_id_fkey,
  ADD CONSTRAINT form_responses_contact_id_fkey
    FOREIGN KEY (contact_id) REFERENCES public.contacts (id) ON DELETE SET NULL;
