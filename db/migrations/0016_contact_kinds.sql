-- Up Migration
--
-- Contacts page tabs: All · Contacts · Leads.
--
-- A "lead contact" is a contact that at least one Meta or manual lead is
-- linked to (meta_leads.contact_id). Every other contact is a plain
-- contact. Nothing is hidden: All shows both.
--
-- filter_contacts() lists one tab, a page at a time, combined with the
-- same tag filter (ANY of the tags) and name/phone/email search as
-- filter_contacts_by_tags(). contact_kind_counts() gives the three tab
-- counts for the same tag filter and search.
--
-- SECURITY: both are SECURITY INVOKER (the default) and STABLE, so the
-- caller's RLS applies to contacts, contact_tags and meta_leads: a member
-- only ever sees their own workspace's rows, and the counts only count
-- them. No grants to anything but the roles that already call
-- filter_contacts_by_tags().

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

-- Down Migration

DROP FUNCTION IF EXISTS public.contact_kind_counts(uuid[], text);
DROP FUNCTION IF EXISTS public.filter_contacts(text, uuid[], text, integer, integer);
