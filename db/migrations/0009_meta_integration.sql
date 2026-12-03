-- Up Migration
--
-- Meta Ads & Leads connection (Facebook Login for Business).
--
-- An owner/admin connects a Meta Business portfolio; the app stores the
-- (encrypted) Business Integration System User token, the ad accounts it
-- reports on and the Facebook Pages it receives lead webhooks for.
--
-- SECURITY
--   * RLS on every table, policies via is_account_member().
--   * Token columns (access_token, page_access_token) are NOT granted to
--     wacrm_app at all — column-level privileges, so a signed-in member
--     can't read even the ciphertext through PostgREST or withTenant.
--     Only wacrm_service (server routes, webhooks, cron) reads them.
--   * wacrm_app gets SELECT only. Every write (connect, pick assets,
--     disconnect) goes through a server route that checks the caller is
--     owner/admin and then writes with the service role, scoped by
--     account_id: selecting a Page also subscribes it with Meta using
--     its Page token, which the browser must never hold.
--   * One *selected* row per page_id across all tenants
--     (meta_pages_selected_page_uniq), so a leadgen webhook carrying a
--     page_id maps to exactly one account.

CREATE TABLE public.meta_connections (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id          uuid NOT NULL REFERENCES public.accounts (id) ON DELETE CASCADE,
  -- The Meta user / system user the token belongs to (GET /me).
  meta_user_id        text,
  meta_user_name      text,
  business_id         text,
  business_name       text,
  -- Set for Business Integration System User tokens (GET /me?fields=client_business_id).
  client_business_id  text,
  token_type          text NOT NULL DEFAULT 'system_user'
                        CHECK (token_type IN ('system_user', 'user')),
  access_token        text NOT NULL,          -- encrypt()ed, never sent to a browser
  token_expires_at    timestamptz,            -- NULL = does not expire (system user)
  scopes              text[] NOT NULL DEFAULT '{}',
  status              text NOT NULL DEFAULT 'pending'
                        CHECK (status IN ('pending', 'connected', 'error', 'disconnected')),
  connected_by        uuid REFERENCES auth.users (id) ON DELETE SET NULL,
  connected_at        timestamptz,
  last_checked_at     timestamptz,
  last_error          text,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now()
);
-- One live connection per account; disconnected rows are kept only
-- until the next connect replaces them.
CREATE UNIQUE INDEX meta_connections_account_uniq
  ON public.meta_connections (account_id)
  WHERE status <> 'disconnected';
CREATE INDEX meta_connections_account_idx ON public.meta_connections (account_id);

CREATE TABLE public.meta_ad_accounts (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id      uuid NOT NULL REFERENCES public.accounts (id) ON DELETE CASCADE,
  connection_id   uuid NOT NULL REFERENCES public.meta_connections (id) ON DELETE CASCADE,
  ad_account_id   text NOT NULL CHECK (ad_account_id ~ '^act_[0-9]+$'),
  name            text,
  currency        text,
  timezone_name   text,
  account_status  integer,
  business_id     text,
  is_selected     boolean NOT NULL DEFAULT false,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (account_id, ad_account_id)
);
CREATE INDEX meta_ad_accounts_selected_idx
  ON public.meta_ad_accounts (account_id) WHERE is_selected;

CREATE TABLE public.meta_pages (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id              uuid NOT NULL REFERENCES public.accounts (id) ON DELETE CASCADE,
  connection_id           uuid NOT NULL REFERENCES public.meta_connections (id) ON DELETE CASCADE,
  page_id                 text NOT NULL CHECK (page_id ~ '^[0-9]+$'),
  name                    text,
  page_access_token       text,               -- encrypt()ed, never sent to a browser
  -- Page tasks the connected user has (ADVERTISE is needed for leads).
  tasks                   text[] NOT NULL DEFAULT '{}',
  is_selected             boolean NOT NULL DEFAULT false,
  leadgen_subscribed_at   timestamptz,
  last_error              text,
  created_at              timestamptz NOT NULL DEFAULT now(),
  updated_at              timestamptz NOT NULL DEFAULT now(),
  UNIQUE (account_id, page_id)
);
CREATE UNIQUE INDEX meta_pages_selected_page_uniq
  ON public.meta_pages (page_id) WHERE is_selected;
CREATE INDEX meta_pages_selected_idx
  ON public.meta_pages (account_id) WHERE is_selected;

CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.meta_connections
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.meta_ad_accounts
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.meta_pages
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

ALTER TABLE public.meta_connections ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.meta_ad_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.meta_pages ENABLE ROW LEVEL SECURITY;

-- Members of the account can see the connection state; writes are
-- service-role only (no INSERT/UPDATE/DELETE grant to wacrm_app).
CREATE POLICY meta_connections_select ON public.meta_connections
  FOR SELECT USING (public.is_account_member(account_id));
CREATE POLICY meta_ad_accounts_select ON public.meta_ad_accounts
  FOR SELECT USING (public.is_account_member(account_id));
CREATE POLICY meta_pages_select ON public.meta_pages
  FOR SELECT USING (public.is_account_member(account_id));

REVOKE ALL ON TABLE public.meta_connections, public.meta_ad_accounts, public.meta_pages FROM PUBLIC;

GRANT SELECT (
  id, account_id, meta_user_id, meta_user_name, business_id, business_name,
  client_business_id, token_type, token_expires_at, scopes, status,
  connected_by, connected_at, last_checked_at, last_error, created_at, updated_at
) ON public.meta_connections TO wacrm_app;

GRANT SELECT ON public.meta_ad_accounts TO wacrm_app;

GRANT SELECT (
  id, account_id, connection_id, page_id, name, tasks, is_selected,
  leadgen_subscribed_at, last_error, created_at, updated_at
) ON public.meta_pages TO wacrm_app;

GRANT SELECT, INSERT, UPDATE, DELETE
  ON public.meta_connections, public.meta_ad_accounts, public.meta_pages
  TO wacrm_service;

COMMENT ON TABLE public.meta_connections IS
  'Meta Ads & Leads connection per account. access_token is encrypted and not granted to wacrm_app.';
COMMENT ON TABLE public.meta_pages IS
  'Facebook Pages picked for lead capture. page_access_token is encrypted and not granted to wacrm_app; a selected page_id is unique across accounts.';

-- Down Migration

DROP TABLE IF EXISTS public.meta_pages;
DROP TABLE IF EXISTS public.meta_ad_accounts;
DROP TABLE IF EXISTS public.meta_connections;
