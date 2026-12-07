-- Up Migration
--
-- Contact owners and automatic round-robin assignment.
--
-- 1. contacts.assigned_to: a contact can belong to a teammate, like a lead.
--    A trigger refuses anyone who isn't an owner, admin or agent of the
--    contact's workspace (viewers can't own records).
--
-- 2. assignment_rules / assignment_rule_members: per workspace and per
--    scope ('leads' = Meta and manual leads, 'contacts'), whether new
--    records are assigned automatically and each teammate's share: a
--    number from 0 to 10. 2 and 1 means the first gets 2 of every 3;
--    0 leaves someone out. No member rows = everyone (but viewers) takes
--    an equal turn.
--
-- 3. pick_assignee(account, scope): the next teammate in the rotation.
--    The turn counter is advanced by one upsert, which takes a row lock,
--    so two leads arriving at the same moment never get the same turn.
--    The rotation is interleaved (2 and 1 gives A, B, A, not A, A, B).
--
-- 4. Triggers apply the rules on INSERT, so every way a record is made is
--    covered: Meta webhooks and polling, manual leads, the API, CSV
--    imports, inbound WhatsApp messages. A record that already names an
--    assignee keeps it. Leads imported from history (source 'backfill')
--    are not assigned.
--    When a lead creates its contact, the contact gets the lead's owner.
--    The new owner of a lead hears about it (a lead_assigned
--    notification), unless they made the lead themselves.
--
-- SECURITY: both tables have account_id, RLS on, and members of the
-- workspace may only read them (is_account_member). No client role can
-- write them: settings are saved through /api/settings/assignment
-- (admin or owner) with the service role, always scoped by account_id.
-- pick_assignee and the trigger functions are SECURITY DEFINER with a
-- fixed search_path; pick_assignee is executable by the service role
-- only (automations call it), and every query in it is filtered by the
-- account it was given.

-- ── 1. Contact owner ───────────────────────────────────────────────────

ALTER TABLE public.contacts
  ADD COLUMN assigned_to uuid REFERENCES auth.users (id) ON DELETE SET NULL;
CREATE INDEX idx_contacts_account_assigned ON public.contacts (account_id, assigned_to);

CREATE FUNCTION public.enforce_contact_assignee_membership() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path TO 'public'
AS $$
BEGIN
  IF NEW.assigned_to IS NULL THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE'
     AND NEW.assigned_to IS NOT DISTINCT FROM OLD.assigned_to
     AND NEW.account_id IS NOT DISTINCT FROM OLD.account_id THEN
    RETURN NEW;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM account_members
    WHERE user_id = NEW.assigned_to
      AND account_id = NEW.account_id
      AND account_role <> 'viewer'
  ) THEN
    RAISE EXCEPTION 'contact assignee must be an owner, admin or agent of the workspace'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER enforce_contact_assignee_membership
  BEFORE INSERT OR UPDATE OF assigned_to, account_id ON public.contacts
  FOR EACH ROW EXECUTE FUNCTION public.enforce_contact_assignee_membership();

-- ── 2. Rules ───────────────────────────────────────────────────────────

CREATE TABLE public.assignment_rules (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id  uuid NOT NULL REFERENCES public.accounts (id) ON DELETE CASCADE,
  scope       text NOT NULL CHECK (scope IN ('leads', 'contacts')),
  enabled     boolean NOT NULL DEFAULT false,
  -- How many turns have been handed out; the next is turn mod pool size.
  turn        bigint NOT NULL DEFAULT 0,
  updated_by  uuid REFERENCES auth.users (id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (account_id, scope)
);

CREATE TABLE public.assignment_rule_members (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id  uuid NOT NULL,
  scope       text NOT NULL,
  user_id     uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  weight      smallint NOT NULL DEFAULT 1 CHECK (weight BETWEEN 0 AND 10),
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (account_id, scope, user_id),
  FOREIGN KEY (account_id, scope)
    REFERENCES public.assignment_rules (account_id, scope) ON DELETE CASCADE
);

ALTER TABLE public.assignment_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.assignment_rule_members ENABLE ROW LEVEL SECURITY;

CREATE POLICY assignment_rules_select ON public.assignment_rules
  FOR SELECT USING (public.is_account_member(account_id));
CREATE POLICY assignment_rule_members_select ON public.assignment_rule_members
  FOR SELECT USING (public.is_account_member(account_id));

REVOKE ALL ON TABLE public.assignment_rules, public.assignment_rule_members FROM PUBLIC;
GRANT SELECT ON public.assignment_rules, public.assignment_rule_members TO wacrm_app;
GRANT SELECT, INSERT, UPDATE, DELETE
  ON public.assignment_rules, public.assignment_rule_members
  TO wacrm_service;

-- ── 3. The rotation ────────────────────────────────────────────────────

CREATE FUNCTION public.pick_assignee(p_account_id uuid, p_scope text) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path TO 'public'
AS $$
DECLARE
  v_turn bigint;
  v_configured boolean;
  v_pick uuid;
BEGIN
  IF p_account_id IS NULL OR p_scope IS NULL OR p_scope NOT IN ('leads', 'contacts') THEN
    RETURN NULL;
  END IF;

  INSERT INTO assignment_rules (account_id, scope, turn)
  VALUES (p_account_id, p_scope, 1)
  ON CONFLICT (account_id, scope) DO UPDATE SET turn = assignment_rules.turn + 1
  RETURNING turn - 1 INTO v_turn;

  v_configured := EXISTS (
    SELECT 1 FROM assignment_rule_members
    WHERE account_id = p_account_id AND scope = p_scope
  );

  WITH pool AS (
    SELECT m.user_id, m.weight::int AS weight
    FROM assignment_rule_members m
    JOIN account_members am ON am.account_id = m.account_id AND am.user_id = m.user_id
    WHERE v_configured
      AND m.account_id = p_account_id
      AND m.scope = p_scope
      AND m.weight > 0
      AND am.account_role <> 'viewer'
    UNION ALL
    SELECT am.user_id, 1
    FROM account_members am
    WHERE NOT v_configured
      AND am.account_id = p_account_id
      AND am.account_role <> 'viewer'
  ),
  slots AS (
    SELECT p.user_id,
           row_number() OVER (ORDER BY (g - 0.5) / p.weight, p.user_id) - 1 AS n,
           count(*) OVER () AS total
    FROM pool p
    CROSS JOIN LATERAL generate_series(1, p.weight) AS g
  )
  SELECT user_id INTO v_pick FROM slots WHERE n = v_turn % total;

  RETURN v_pick;
END;
$$;

REVOKE ALL ON FUNCTION public.pick_assignee(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.pick_assignee(uuid, text) TO wacrm_service;

-- ── 4. Applying the rules ──────────────────────────────────────────────

CREATE FUNCTION public.auto_assign_contact() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path TO 'public'
AS $$
BEGIN
  IF NEW.assigned_to IS NULL AND EXISTS (
    SELECT 1 FROM assignment_rules
    WHERE account_id = NEW.account_id AND scope = 'contacts' AND enabled
  ) THEN
    NEW.assigned_to := pick_assignee(NEW.account_id, 'contacts');
  END IF;
  RETURN NEW;
END;
$$;

-- Runs before enforce_contact_assignee_membership (triggers fire in name order).
CREATE TRIGGER auto_assign_contact
  BEFORE INSERT ON public.contacts
  FOR EACH ROW EXECUTE FUNCTION public.auto_assign_contact();

CREATE FUNCTION public.auto_assign_lead() RETURNS trigger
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

CREATE TRIGGER auto_assign_lead
  BEFORE INSERT ON public.meta_leads
  FOR EACH ROW EXECUTE FUNCTION public.auto_assign_lead();

CREATE FUNCTION public.after_lead_assigned() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path TO 'public'
AS $$
BEGIN
  IF NEW.assigned_to IS NULL THEN
    RETURN NEW;
  END IF;

  -- A contact this lead just created takes the lead's owner.
  IF NEW.contact_created AND NEW.contact_id IS NOT NULL THEN
    UPDATE contacts SET assigned_to = NEW.assigned_to
    WHERE id = NEW.contact_id
      AND account_id = NEW.account_id
      AND assigned_to IS DISTINCT FROM NEW.assigned_to;
  END IF;

  IF NEW.assigned_to IS DISTINCT FROM NEW.created_by THEN
    INSERT INTO notifications (account_id, user_id, type, lead_id, contact_id, actor_user_id, title)
    VALUES (
      NEW.account_id,
      NEW.assigned_to,
      'lead_assigned',
      NEW.id,
      NEW.contact_id,
      NEW.created_by,
      left(coalesce(nullif(NEW.full_name, ''), NEW.phone, NEW.email, 'Lead'), 200)
    );
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER after_lead_assigned
  AFTER INSERT ON public.meta_leads
  FOR EACH ROW EXECUTE FUNCTION public.after_lead_assigned();

REVOKE ALL ON FUNCTION public.enforce_contact_assignee_membership() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.auto_assign_contact() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.auto_assign_lead() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.after_lead_assigned() FROM PUBLIC;

-- ── 5. Contacts page: filter by owner ──────────────────────────────────
-- Same as 0016, plus p_assigned: NULL = anyone, 'me' = the caller,
-- 'none' = nobody, or a member's user id. Still SECURITY INVOKER: the
-- caller's RLS applies.

DROP FUNCTION public.filter_contacts(text, uuid[], text, integer, integer);
DROP FUNCTION public.contact_kind_counts(uuid[], text);

CREATE FUNCTION public.contact_assignee_matches(p_assigned_to uuid, p_assigned text) RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path TO 'public'
AS $$
  SELECT CASE
    WHEN p_assigned IS NULL OR p_assigned = '' THEN true
    WHEN p_assigned = 'none' THEN p_assigned_to IS NULL
    WHEN p_assigned = 'me' THEN p_assigned_to = auth.uid()
    WHEN p_assigned ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      THEN p_assigned_to = p_assigned::uuid
    ELSE false
  END;
$$;

CREATE FUNCTION public.filter_contacts(
  p_kind text DEFAULT 'all',
  p_tag_ids uuid[] DEFAULT NULL,
  p_search text DEFAULT NULL,
  p_limit integer DEFAULT 25,
  p_offset integer DEFAULT 0,
  p_assigned text DEFAULT NULL
) RETURNS TABLE(contact public.contacts, is_lead boolean, total_count bigint)
  LANGUAGE sql STABLE
  SET search_path TO 'public'
AS $$
  WITH tagged AS (
    SELECT c.id, c.created_at,
           EXISTS (SELECT 1 FROM meta_leads l WHERE l.contact_id = c.id) AS is_lead
    FROM contacts c
    WHERE (
        p_tag_ids IS NULL OR cardinality(p_tag_ids) = 0
        OR EXISTS (
          SELECT 1 FROM contact_tags ct
          WHERE ct.contact_id = c.id AND ct.tag_id = ANY(p_tag_ids)
        )
      )
      AND (
        p_search IS NULL
        OR c.name ILIKE '%' || p_search || '%'
        OR c.phone ILIKE '%' || p_search || '%'
        OR c.email ILIKE '%' || p_search || '%'
      )
      AND contact_assignee_matches(c.assigned_to, p_assigned)
  ),
  matched AS (
    SELECT * FROM tagged
    WHERE CASE coalesce(p_kind, 'all')
      WHEN 'leads' THEN is_lead
      WHEN 'contacts' THEN NOT is_lead
      ELSE true
    END
  ),
  page AS (
    SELECT id, is_lead, count(*) OVER() AS total_count
    FROM matched
    ORDER BY created_at DESC, id
    LIMIT least(greatest(coalesce(p_limit, 25), 1), 500)
    OFFSET greatest(coalesce(p_offset, 0), 0)
  )
  SELECT c AS contact, page.is_lead, page.total_count
  FROM page
  JOIN contacts c ON c.id = page.id
  ORDER BY c.created_at DESC, c.id;
$$;

CREATE FUNCTION public.contact_kind_counts(
  p_tag_ids uuid[] DEFAULT NULL,
  p_search text DEFAULT NULL,
  p_assigned text DEFAULT NULL
) RETURNS TABLE(all_count bigint, contact_count bigint, lead_count bigint)
  LANGUAGE sql STABLE
  SET search_path TO 'public'
AS $$
  WITH tagged AS (
    SELECT EXISTS (SELECT 1 FROM meta_leads l WHERE l.contact_id = c.id) AS is_lead
    FROM contacts c
    WHERE (
        p_tag_ids IS NULL OR cardinality(p_tag_ids) = 0
        OR EXISTS (
          SELECT 1 FROM contact_tags ct
          WHERE ct.contact_id = c.id AND ct.tag_id = ANY(p_tag_ids)
        )
      )
      AND (
        p_search IS NULL
        OR c.name ILIKE '%' || p_search || '%'
        OR c.phone ILIKE '%' || p_search || '%'
        OR c.email ILIKE '%' || p_search || '%'
      )
      AND contact_assignee_matches(c.assigned_to, p_assigned)
  )
  SELECT count(*),
         count(*) FILTER (WHERE NOT is_lead),
         count(*) FILTER (WHERE is_lead)
  FROM tagged;
$$;

REVOKE ALL ON FUNCTION public.contact_assignee_matches(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.contact_assignee_matches(uuid, text) TO wacrm_app, wacrm_service;
REVOKE ALL ON FUNCTION public.filter_contacts(text, uuid[], text, integer, integer, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.filter_contacts(text, uuid[], text, integer, integer, text) TO wacrm_app, wacrm_service;
REVOKE ALL ON FUNCTION public.contact_kind_counts(uuid[], text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.contact_kind_counts(uuid[], text, text) TO wacrm_app, wacrm_service;

-- Down Migration

DROP FUNCTION IF EXISTS public.contact_kind_counts(uuid[], text, text);
DROP FUNCTION IF EXISTS public.filter_contacts(text, uuid[], text, integer, integer, text);
DROP FUNCTION IF EXISTS public.contact_assignee_matches(uuid, text);

CREATE FUNCTION public.filter_contacts(
  p_kind text DEFAULT 'all',
  p_tag_ids uuid[] DEFAULT NULL,
  p_search text DEFAULT NULL,
  p_limit integer DEFAULT 25,
  p_offset integer DEFAULT 0
) RETURNS TABLE(contact public.contacts, is_lead boolean, total_count bigint)
  LANGUAGE sql STABLE
  SET search_path TO 'public'
AS $$
  WITH tagged AS (
    SELECT c.id, c.created_at,
           EXISTS (SELECT 1 FROM meta_leads l WHERE l.contact_id = c.id) AS is_lead
    FROM contacts c
    WHERE (
        p_tag_ids IS NULL OR cardinality(p_tag_ids) = 0
        OR EXISTS (
          SELECT 1 FROM contact_tags ct
          WHERE ct.contact_id = c.id AND ct.tag_id = ANY(p_tag_ids)
        )
      )
      AND (
        p_search IS NULL
        OR c.name ILIKE '%' || p_search || '%'
        OR c.phone ILIKE '%' || p_search || '%'
        OR c.email ILIKE '%' || p_search || '%'
      )
  ),
  matched AS (
    SELECT * FROM tagged
    WHERE CASE coalesce(p_kind, 'all')
      WHEN 'leads' THEN is_lead
      WHEN 'contacts' THEN NOT is_lead
      ELSE true
    END
  ),
  page AS (
    SELECT id, is_lead, count(*) OVER() AS total_count
    FROM matched
    ORDER BY created_at DESC, id
    LIMIT least(greatest(coalesce(p_limit, 25), 1), 500)
    OFFSET greatest(coalesce(p_offset, 0), 0)
  )
  SELECT c AS contact, page.is_lead, page.total_count
  FROM page
  JOIN contacts c ON c.id = page.id
  ORDER BY c.created_at DESC, c.id;
$$;

CREATE FUNCTION public.contact_kind_counts(
  p_tag_ids uuid[] DEFAULT NULL,
  p_search text DEFAULT NULL
) RETURNS TABLE(all_count bigint, contact_count bigint, lead_count bigint)
  LANGUAGE sql STABLE
  SET search_path TO 'public'
AS $$
  WITH tagged AS (
    SELECT EXISTS (SELECT 1 FROM meta_leads l WHERE l.contact_id = c.id) AS is_lead
    FROM contacts c
    WHERE (
        p_tag_ids IS NULL OR cardinality(p_tag_ids) = 0
        OR EXISTS (
          SELECT 1 FROM contact_tags ct
          WHERE ct.contact_id = c.id AND ct.tag_id = ANY(p_tag_ids)
        )
      )
      AND (
        p_search IS NULL
        OR c.name ILIKE '%' || p_search || '%'
        OR c.phone ILIKE '%' || p_search || '%'
        OR c.email ILIKE '%' || p_search || '%'
      )
  )
  SELECT count(*),
         count(*) FILTER (WHERE NOT is_lead),
         count(*) FILTER (WHERE is_lead)
  FROM tagged;
$$;

REVOKE ALL ON FUNCTION public.filter_contacts(text, uuid[], text, integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.filter_contacts(text, uuid[], text, integer, integer) TO wacrm_app, wacrm_service;
REVOKE ALL ON FUNCTION public.contact_kind_counts(uuid[], text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.contact_kind_counts(uuid[], text) TO wacrm_app, wacrm_service;

DROP TRIGGER IF EXISTS after_lead_assigned ON public.meta_leads;
DROP TRIGGER IF EXISTS auto_assign_lead ON public.meta_leads;
DROP TRIGGER IF EXISTS auto_assign_contact ON public.contacts;
DROP FUNCTION IF EXISTS public.after_lead_assigned();
DROP FUNCTION IF EXISTS public.auto_assign_lead();
DROP FUNCTION IF EXISTS public.auto_assign_contact();
DROP FUNCTION IF EXISTS public.pick_assignee(uuid, text);
DROP TABLE IF EXISTS public.assignment_rule_members;
DROP TABLE IF EXISTS public.assignment_rules;
DROP TRIGGER IF EXISTS enforce_contact_assignee_membership ON public.contacts;
DROP FUNCTION IF EXISTS public.enforce_contact_assignee_membership();
DROP INDEX IF EXISTS public.idx_contacts_account_assigned;
ALTER TABLE public.contacts DROP COLUMN IF EXISTS assigned_to;
