-- Up Migration
--
-- AI agent profile: a name and a trigger for the workspace's AI agent.
--
-- 1. agent_name: what the agent calls itself in replies ("Riya from
--    Acme"). Optional; the live test chat shows it in its header.
--
-- 2. trigger_mode: when the agent starts answering a WhatsApp chat.
--      'any'              every chat (the behaviour before this change);
--      'new_conversation' only chats where the customer's message is the
--                         first one in the conversation;
--      'keyword'          only chats whose latest customer message
--                         contains one of trigger_keywords.
--    Once the agent has replied in a chat it keeps going there, within
--    the per-conversation reply cap, so a conversation it started is
--    never dropped half way.
--
-- 3. trigger_keywords: the words for 'keyword' mode, matched without
--    regard to case. At most 20 of up to 40 characters each (enforced by
--    the API; the CHECK keeps the list bounded).
--
-- SECURITY: new columns on an existing table. ai_configs already has
-- account_id, RLS enabled and is_account_member policies (members read,
-- admins write); these columns inherit them. None of them is secret.

ALTER TABLE public.ai_configs
  ADD COLUMN agent_name text,
  ADD COLUMN trigger_mode text NOT NULL DEFAULT 'any',
  ADD COLUMN trigger_keywords text[] NOT NULL DEFAULT '{}'::text[];

ALTER TABLE public.ai_configs
  ADD CONSTRAINT ai_configs_trigger_mode_check
    CHECK (trigger_mode IN ('any', 'new_conversation', 'keyword')),
  ADD CONSTRAINT ai_configs_agent_name_length_check
    CHECK (agent_name IS NULL OR char_length(agent_name) <= 60),
  ADD CONSTRAINT ai_configs_trigger_keywords_count_check
    CHECK (cardinality(trigger_keywords) <= 20);

-- Down Migration

ALTER TABLE public.ai_configs
  DROP CONSTRAINT IF EXISTS ai_configs_trigger_keywords_count_check,
  DROP CONSTRAINT IF EXISTS ai_configs_agent_name_length_check,
  DROP CONSTRAINT IF EXISTS ai_configs_trigger_mode_check;

ALTER TABLE public.ai_configs
  DROP COLUMN IF EXISTS trigger_keywords,
  DROP COLUMN IF EXISTS trigger_mode,
  DROP COLUMN IF EXISTS agent_name;
