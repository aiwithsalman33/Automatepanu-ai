-- Up Migration
--
-- Meta Ads & Leads: connect with a pasted access token instead of
-- Facebook Login for Business.
--
-- An owner/admin pastes a System User (or user) access token from their
-- own Meta app in Settings, and optionally that app's secret. Nothing
-- Meta-specific has to be configured on the server any more.
--
--   app_id                the Meta app the token belongs to (GET /app)
--   app_secret            encrypt()ed; signs Graph calls (appsecret_proof)
--                         and verifies this account's leadgen webhooks.
--                         NULL = no instant webhooks; leads are polled.
--   webhook_verify_token  random per account; the Verify token to enter
--                         for the Page leadgen webhook in the Meta app
--
-- SECURITY: column-level grants (0009) mean new columns are NOT readable
-- by wacrm_app. webhook_verify_token is shown to owners/admins through a
-- server route, never selected by the browser directly.

ALTER TABLE public.meta_connections
  ADD COLUMN app_id               text,
  ADD COLUMN app_secret           text,
  ADD COLUMN webhook_verify_token text;

CREATE UNIQUE INDEX meta_connections_verify_token_uniq
  ON public.meta_connections (webhook_verify_token)
  WHERE webhook_verify_token IS NOT NULL;

-- Down Migration

DROP INDEX IF EXISTS public.meta_connections_verify_token_uniq;
ALTER TABLE public.meta_connections
  DROP COLUMN IF EXISTS webhook_verify_token,
  DROP COLUMN IF EXISTS app_secret,
  DROP COLUMN IF EXISTS app_id;
