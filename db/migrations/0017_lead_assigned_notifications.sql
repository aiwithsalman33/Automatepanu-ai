-- Up Migration
--
-- Tell a teammate when a lead is assigned to them: a new notification
-- type, 'lead_assigned', next to 'conversation_assigned' and
-- 'lead_received'. It uses the existing lead_id column (0011).
--
-- SECURITY: no change. Notifications are written by the service role,
-- always with the lead's account_id, and each user reads only their own
-- rows (notifications_select: auth.uid() = user_id).

ALTER TABLE public.notifications DROP CONSTRAINT IF EXISTS notifications_type_check;
ALTER TABLE public.notifications
  ADD CONSTRAINT notifications_type_check
  CHECK (type IN ('conversation_assigned', 'lead_received', 'lead_assigned'));

-- Down Migration

DELETE FROM public.notifications WHERE type = 'lead_assigned';
ALTER TABLE public.notifications DROP CONSTRAINT IF EXISTS notifications_type_check;
ALTER TABLE public.notifications
  ADD CONSTRAINT notifications_type_check CHECK (type IN ('conversation_assigned', 'lead_received'));
