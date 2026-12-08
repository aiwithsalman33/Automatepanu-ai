-- Up Migration
--
-- Forms: a workspace builds a form (like Google Forms), shares a public
-- link /f/<public_id> that anyone can open without signing in, and every
-- response lands in the CRM: stored here, linked to a contact and, when
-- the form says so, turned into a lead on the Leads page.
--
-- 1. forms: the form. `schema` is the editable draft; `published_schema`
--    is what the public page shows, copied from `schema` on Publish
--    (`version` goes up by one each time). `public_id` is a random
--    URL-safe id, never the uuid, so links reveal nothing internal.
--    `deleted_at` hides a form that still has responses (soft delete).
--
-- 2. form_responses: one row per submission. `answers` is keyed by the
--    fields' stable ids; `schema_snapshot` is the published schema at
--    submit time, so old answers still render after the form changes.
--    name / email / phone are copied out for search and dedupe. The IP
--    is stored only as a salted sha256 (`ip_hash`). `ingested_at` makes
--    the CRM side (contact, lead, automations) run once per response.
--
-- 3. form_response_files: files uploaded through a file-upload field.
--    The objects live in private storage under the form's account; the
--    dashboard downloads them through an authenticated route.
--
-- 4. meta_leads: a new source, 'website_form', with no leadgen_id, a
--    link to the response (`form_response_id`, one lead per response)
--    and to the form (`website_form_id`). Form leads go through the same
--    statuses, assignee, auto-assign trigger (0018) and auto-message
--    columns as Meta leads, and count as "is lead" in filter_contacts().
--
-- 5. notifications: type 'form_response' for a new response that did
--    not create a lead (a lead already notifies as 'lead_received').
--
-- SECURITY
--   * account_id NOT NULL on every table, RLS on, policies through
--     is_account_member(account_id[, role]).
--   * forms: members read; admins and owners insert, update and delete
--     (the routes check the same role).
--   * form_responses: members read; agents may change `status` only
--     (mark spam), through a column grant; admins delete. Inserts are
--     service-role only: the public submit route resolves account_id
--     from the form row, never from the request body.
--   * form_response_files: members read; writes are service-role only.
--   * Nothing is granted to anon: the public page reads with the service
--     role and selects only public columns.

-- ------------------------------------------------------------
-- 1. forms
-- ------------------------------------------------------------
CREATE TABLE public.forms (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id        uuid NOT NULL REFERENCES public.accounts (id) ON DELETE CASCADE,
  public_id         text NOT NULL CHECK (public_id ~ '^[A-Za-z0-9_-]{12,32}$'),
  title             text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 200),
  description       text CHECK (description IS NULL OR char_length(description) <= 5000),
  status            text NOT NULL DEFAULT 'draft'
                      CHECK (status IN ('draft', 'published', 'closed')),
  -- Sections + fields (src/lib/forms/schema.ts), the editable draft.
  schema            jsonb NOT NULL DEFAULT '{"sections": []}'::jsonb,
  -- What the public page shows; set on Publish. NULL = never published.
  published_schema  jsonb,
  version           integer NOT NULL DEFAULT 0 CHECK (version >= 0),
  -- collect_contact, create_lead, default_tags, assign_to, limit_one_per,
  -- close_at, max_responses, confirmation, whatsapp_cta, notify,
  -- language, require_captcha, privacy_url, allow_indexing, retention_days
  settings          jsonb NOT NULL DEFAULT '{}'::jsonb,
  -- accent colour, logo url, cover image url, button text
  theme             jsonb NOT NULL DEFAULT '{}'::jsonb,
  response_count    integer NOT NULL DEFAULT 0 CHECK (response_count >= 0),
  last_response_at  timestamptz,
  created_by        uuid REFERENCES auth.users (id) ON DELETE SET NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  published_at      timestamptz,
  closed_at         timestamptz,
  deleted_at        timestamptz,
  CONSTRAINT forms_schema_object CHECK (jsonb_typeof(schema) = 'object'),
  CONSTRAINT forms_published_schema_object
    CHECK (published_schema IS NULL OR jsonb_typeof(published_schema) = 'object'),
  CONSTRAINT forms_settings_object CHECK (jsonb_typeof(settings) = 'object'),
  CONSTRAINT forms_theme_object CHECK (jsonb_typeof(theme) = 'object'),
  -- A form that is live has something to show.
  CONSTRAINT forms_published_has_schema CHECK (status = 'draft' OR published_schema IS NOT NULL)
);
CREATE UNIQUE INDEX forms_public_id_key ON public.forms (public_id);
CREATE INDEX forms_account_idx ON public.forms (account_id, created_at DESC) WHERE deleted_at IS NULL;

-- updated_at tracks edits to the form itself, not new responses.
CREATE TRIGGER set_updated_at
  BEFORE UPDATE OF title, description, status, schema, published_schema, settings, theme, deleted_at
  ON public.forms
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- ------------------------------------------------------------
-- 2. form_responses
-- ------------------------------------------------------------
CREATE TABLE public.form_responses (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id        uuid NOT NULL REFERENCES public.accounts (id) ON DELETE CASCADE,
  form_id           uuid NOT NULL REFERENCES public.forms (id) ON DELETE CASCADE,
  form_version      integer NOT NULL CHECK (form_version >= 1),
  -- { "<fieldId>": value }
  answers           jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(answers) = 'object'),
  -- forms.published_schema at submit time.
  schema_snapshot   jsonb NOT NULL CHECK (jsonb_typeof(schema_snapshot) = 'object'),
  contact_id        uuid REFERENCES public.contacts (id) ON DELETE SET NULL,
  lead_id           uuid REFERENCES public.meta_leads (id) ON DELETE SET NULL,
  -- Copied out of the answers for search and dedupe.
  name              text,
  email             text,
  phone             text CHECK (phone IS NULL OR phone ~ '^\+[1-9][0-9]{5,14}$'),  -- E.164
  phone_raw         text,                                                     -- as typed, when it didn't parse
  -- The exact wording the person agreed to, kept with the answer.
  whatsapp_consent  boolean,
  consent_text      text,
  -- Short reference shown on the thank-you screen and put in the
  -- "Continue on WhatsApp" message, so a chat can be linked back.
  reference         text CHECK (reference IS NULL OR reference ~ '^[A-Z0-9]{4,16}$'),
  -- utm_source, utm_medium, utm_campaign, utm_term, utm_content, ref
  utm               jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(utm) = 'object'),
  page_url          text,
  referrer          text,
  ip_hash           text CHECK (ip_hash IS NULL OR ip_hash ~ '^[a-f0-9]{64}$'),
  user_agent        text,
  status            text NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'spam', 'deleted')),
  -- Why a submission was saved as spam (honeypot, too_fast …). No answers.
  spam_reason       text,
  -- CRM side (src/lib/forms/ingest-response.ts): done once per response.
  ingested_at       timestamptz,
  ingest_attempts   integer NOT NULL DEFAULT 0 CHECK (ingest_attempts >= 0),
  ingest_error      text,
  submitted_at      timestamptz NOT NULL DEFAULT now(),
  created_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX form_responses_account_form_idx
  ON public.form_responses (account_id, form_id, submitted_at DESC, id DESC);
CREATE INDEX form_responses_form_phone_idx ON public.form_responses (form_id, phone) WHERE phone IS NOT NULL;
CREATE INDEX form_responses_form_email_idx ON public.form_responses (form_id, lower(email)) WHERE email IS NOT NULL;
CREATE INDEX form_responses_contact_idx ON public.form_responses (contact_id) WHERE contact_id IS NOT NULL;
CREATE UNIQUE INDEX form_responses_reference_key
  ON public.form_responses (account_id, reference) WHERE reference IS NOT NULL;
-- Responses the ingest still owes (retried by the cron loop).
CREATE INDEX form_responses_pending_ingest_idx
  ON public.form_responses (submitted_at) WHERE ingested_at IS NULL AND status = 'new';

-- A response belongs to its form's account. The submit route already
-- takes account_id from the form row; this makes a mismatch impossible.
CREATE FUNCTION public.form_response_account_guard() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path TO 'public'
AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM forms f WHERE f.id = NEW.form_id AND f.account_id = NEW.account_id) THEN
    RAISE EXCEPTION 'form_responses.account_id must match the form''s account' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER form_response_account_guard
  BEFORE INSERT OR UPDATE OF account_id, form_id ON public.form_responses
  FOR EACH ROW EXECUTE FUNCTION public.form_response_account_guard();

-- forms.response_count / last_response_at follow the responses that
-- count (status 'new'). SECURITY DEFINER: an agent marking a response as
-- spam may not update forms directly.
CREATE FUNCTION public.form_response_counter() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path TO 'public'
AS $$
DECLARE
  v_old integer := 0;
  v_new integer := 0;
  v_form uuid;
  v_at timestamptz;
BEGIN
  IF TG_OP = 'DELETE' THEN
    v_form := OLD.form_id;
    IF OLD.status = 'new' THEN v_old := 1; END IF;
  ELSE
    v_form := NEW.form_id;
    v_at := NEW.submitted_at;
    IF NEW.status = 'new' THEN v_new := 1; END IF;
    IF TG_OP = 'UPDATE' AND OLD.status = 'new' THEN v_old := 1; END IF;
  END IF;

  IF v_new > v_old THEN
    UPDATE forms
       SET response_count = response_count + 1,
           last_response_at = greatest(coalesce(last_response_at, v_at), v_at)
     WHERE id = v_form;
  ELSIF v_new < v_old THEN
    -- This row no longer counts (AFTER trigger: an UPDATE already shows
    -- its new status, a DELETE no longer shows the row).
    UPDATE forms
       SET response_count = greatest(response_count - 1, 0),
           last_response_at = (SELECT max(r.submitted_at) FROM form_responses r
                               WHERE r.form_id = v_form AND r.status = 'new')
     WHERE id = v_form;
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER form_response_counter
  AFTER INSERT OR UPDATE OF status OR DELETE ON public.form_responses
  FOR EACH ROW EXECUTE FUNCTION public.form_response_counter();

-- ------------------------------------------------------------
-- 3. form_response_files
-- ------------------------------------------------------------
CREATE TABLE public.form_response_files (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id    uuid NOT NULL REFERENCES public.accounts (id) ON DELETE CASCADE,
  response_id   uuid NOT NULL REFERENCES public.form_responses (id) ON DELETE CASCADE,
  field_id      text NOT NULL CHECK (field_id ~ '^[A-Za-z0-9_-]{1,64}$'),
  storage_path  text NOT NULL,
  file_name     text NOT NULL CHECK (char_length(file_name) BETWEEN 1 AND 255),
  mime          text NOT NULL,
  size_bytes    bigint NOT NULL CHECK (size_bytes >= 0),
  created_at    timestamptz NOT NULL DEFAULT now(),
  -- Objects of an account live under its own prefix only.
  CONSTRAINT form_response_files_path_prefix
    CHECK (storage_path LIKE 'account-' || account_id::text || '/%')
);
CREATE INDEX form_response_files_response_idx ON public.form_response_files (response_id);
CREATE INDEX form_response_files_account_idx ON public.form_response_files (account_id, created_at);

CREATE FUNCTION public.form_response_file_account_guard() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path TO 'public'
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM form_responses r WHERE r.id = NEW.response_id AND r.account_id = NEW.account_id
  ) THEN
    RAISE EXCEPTION 'form_response_files.account_id must match the response''s account' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER form_response_file_account_guard
  BEFORE INSERT OR UPDATE OF account_id, response_id ON public.form_response_files
  FOR EACH ROW EXECUTE FUNCTION public.form_response_file_account_guard();

REVOKE ALL ON FUNCTION public.form_response_account_guard() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.form_response_counter() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.form_response_file_account_guard() FROM PUBLIC;

-- ------------------------------------------------------------
-- RLS + grants
-- ------------------------------------------------------------
ALTER TABLE public.forms ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.form_responses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.form_response_files ENABLE ROW LEVEL SECURITY;

CREATE POLICY forms_select ON public.forms
  FOR SELECT USING (public.is_account_member(account_id));
CREATE POLICY forms_insert ON public.forms
  FOR INSERT WITH CHECK (public.is_account_member(account_id, 'admin'::public.account_role_enum));
CREATE POLICY forms_update ON public.forms
  FOR UPDATE USING (public.is_account_member(account_id, 'admin'::public.account_role_enum))
  WITH CHECK (public.is_account_member(account_id, 'admin'::public.account_role_enum));
CREATE POLICY forms_delete ON public.forms
  FOR DELETE USING (public.is_account_member(account_id, 'admin'::public.account_role_enum));

CREATE POLICY form_responses_select ON public.form_responses
  FOR SELECT USING (public.is_account_member(account_id));
CREATE POLICY form_responses_update ON public.form_responses
  FOR UPDATE USING (public.is_account_member(account_id, 'agent'::public.account_role_enum))
  WITH CHECK (public.is_account_member(account_id, 'agent'::public.account_role_enum));
CREATE POLICY form_responses_delete ON public.form_responses
  FOR DELETE USING (public.is_account_member(account_id, 'admin'::public.account_role_enum));

CREATE POLICY form_response_files_select ON public.form_response_files
  FOR SELECT USING (public.is_account_member(account_id));

REVOKE ALL ON TABLE public.forms, public.form_responses, public.form_response_files FROM PUBLIC;
-- The counters are kept by the trigger; nobody sets them by hand.
GRANT SELECT, DELETE ON public.forms TO wacrm_app;
GRANT INSERT (account_id, public_id, title, description, status, schema, published_schema, version,
              settings, theme, created_by, published_at, closed_at)
  ON public.forms TO wacrm_app;
GRANT UPDATE (title, description, status, schema, published_schema, version, settings, theme,
              published_at, closed_at, deleted_at)
  ON public.forms TO wacrm_app;
GRANT SELECT, DELETE ON public.form_responses TO wacrm_app;
GRANT UPDATE (status) ON public.form_responses TO wacrm_app;
GRANT SELECT ON public.form_response_files TO wacrm_app;
GRANT SELECT, INSERT, UPDATE, DELETE
  ON public.forms, public.form_responses, public.form_response_files
  TO wacrm_service;

-- ------------------------------------------------------------
-- 4. meta_leads: leads from website forms
-- ------------------------------------------------------------
ALTER TABLE public.meta_leads DROP CONSTRAINT IF EXISTS meta_leads_source_check;
ALTER TABLE public.meta_leads
  ADD CONSTRAINT meta_leads_source_check
  CHECK (source IN ('webhook', 'reconcile', 'backfill', 'manual', 'website_form'));
ALTER TABLE public.meta_leads DROP CONSTRAINT IF EXISTS meta_leads_leadgen_id_required;
ALTER TABLE public.meta_leads
  ADD CONSTRAINT meta_leads_leadgen_id_required
  CHECK (leadgen_id IS NOT NULL OR source IN ('manual', 'website_form'));
ALTER TABLE public.meta_leads
  ADD COLUMN form_response_id uuid REFERENCES public.form_responses (id) ON DELETE SET NULL,
  ADD COLUMN website_form_id uuid REFERENCES public.forms (id) ON DELETE SET NULL;
-- One lead per response: a retried ingest can't make a second one.
CREATE UNIQUE INDEX meta_leads_form_response_key
  ON public.meta_leads (form_response_id) WHERE form_response_id IS NOT NULL;
CREATE INDEX meta_leads_account_website_form_idx
  ON public.meta_leads (account_id, website_form_id) WHERE website_form_id IS NOT NULL;

-- ------------------------------------------------------------
-- 5. Notifications for responses that made no lead
-- ------------------------------------------------------------
ALTER TABLE public.notifications DROP CONSTRAINT IF EXISTS notifications_type_check;
ALTER TABLE public.notifications
  ADD CONSTRAINT notifications_type_check
  CHECK (type IN ('conversation_assigned', 'lead_received', 'lead_assigned', 'form_response'));
ALTER TABLE public.notifications
  ADD COLUMN form_response_id uuid REFERENCES public.form_responses (id) ON DELETE CASCADE;

COMMENT ON TABLE public.forms IS
  'Forms built in the CRM and shared by public link (/f/<public_id>).';
COMMENT ON TABLE public.form_responses IS
  'One row per form submission. account_id always comes from the form row.';
COMMENT ON TABLE public.form_response_files IS
  'Files uploaded through form file fields. Private; downloaded through an authenticated route.';

-- Down Migration

ALTER TABLE public.notifications DROP COLUMN IF EXISTS form_response_id;
DELETE FROM public.notifications WHERE type = 'form_response';
ALTER TABLE public.notifications DROP CONSTRAINT IF EXISTS notifications_type_check;
ALTER TABLE public.notifications
  ADD CONSTRAINT notifications_type_check
  CHECK (type IN ('conversation_assigned', 'lead_received', 'lead_assigned'));

DELETE FROM public.meta_leads WHERE source = 'website_form';
DROP INDEX IF EXISTS public.meta_leads_account_website_form_idx;
DROP INDEX IF EXISTS public.meta_leads_form_response_key;
ALTER TABLE public.meta_leads
  DROP COLUMN IF EXISTS website_form_id,
  DROP COLUMN IF EXISTS form_response_id;
ALTER TABLE public.meta_leads DROP CONSTRAINT IF EXISTS meta_leads_leadgen_id_required;
ALTER TABLE public.meta_leads
  ADD CONSTRAINT meta_leads_leadgen_id_required CHECK (leadgen_id IS NOT NULL OR source = 'manual');
ALTER TABLE public.meta_leads DROP CONSTRAINT IF EXISTS meta_leads_source_check;
ALTER TABLE public.meta_leads
  ADD CONSTRAINT meta_leads_source_check CHECK (source IN ('webhook', 'reconcile', 'backfill', 'manual'));

DROP TABLE IF EXISTS public.form_response_files;
DROP TABLE IF EXISTS public.form_responses;
DROP TABLE IF EXISTS public.forms;
DROP FUNCTION IF EXISTS public.form_response_file_account_guard();
DROP FUNCTION IF EXISTS public.form_response_counter();
DROP FUNCTION IF EXISTS public.form_response_account_guard();
