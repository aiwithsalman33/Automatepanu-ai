-- Up Migration
--
-- Website-form leads and the leads auto-assign rotation (0018).
--
-- A form chooses who gets its leads (Settings → In your CRM → "Assign new
-- leads to"):
--   'auto'     the leads rotation, exactly like Meta and manual leads;
--   a user id  that teammate (the app sets assigned_to on insert, so the
--              rotation is skipped as for any pre-assigned lead);
--   'none'     nobody. assigned_to is NULL on insert, which the rotation
--              would fill in, so auto_assign_lead() now leaves alone a
--              website_form lead whose form says 'none'.
-- Everything else about the trigger is unchanged.

CREATE OR REPLACE FUNCTION public.auto_assign_lead() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path TO 'public'
AS $$
BEGIN
  IF NEW.assigned_to IS NULL
     AND NEW.source IS DISTINCT FROM 'backfill'
     AND NOT (
       NEW.source = 'website_form'
       AND EXISTS (
         SELECT 1 FROM forms
         WHERE id = NEW.website_form_id
           AND account_id = NEW.account_id
           AND settings ->> 'assign_to' = 'none'
       )
     )
     AND EXISTS (
       SELECT 1 FROM assignment_rules
       WHERE account_id = NEW.account_id AND scope = 'leads' AND enabled
     ) THEN
    NEW.assigned_to := pick_assignee(NEW.account_id, 'leads');
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.auto_assign_lead() FROM PUBLIC;

-- Down Migration

CREATE OR REPLACE FUNCTION public.auto_assign_lead() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path TO 'public'
AS $$
BEGIN
  IF NEW.assigned_to IS NULL
     AND NEW.source IS DISTINCT FROM 'backfill'
     AND EXISTS (
       SELECT 1 FROM assignment_rules
       WHERE account_id = NEW.account_id AND scope = 'leads' AND enabled
     ) THEN
    NEW.assigned_to := pick_assignee(NEW.account_id, 'leads');
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.auto_assign_lead() FROM PUBLIC;
