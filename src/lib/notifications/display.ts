import type { Notification } from '@/types'

/**
 * Where a notification leads when clicked. Shared by the bell popover
 * and the Notifications page so both agree.
 */
export function notificationHref(n: Pick<Notification, 'type' | 'conversation_id' | 'lead_id'>): string | null {
  if (n.type === 'lead_received' && n.lead_id) return `/leads?lead=${n.lead_id}`
  if (n.conversation_id) return `/inbox?c=${n.conversation_id}`
  return null
}
