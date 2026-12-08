import type { Notification } from '@/types'

/**
 * Where a notification leads when clicked. Shared by the bell popover
 * and the Notifications page so both agree.
 */
export function notificationHref(
  n: Pick<Notification, 'type' | 'conversation_id' | 'lead_id'> & { form_response_id?: string },
): string | null {
  if ((n.type === 'lead_received' || n.type === 'lead_assigned') && n.lead_id) return `/leads?lead=${n.lead_id}`
  if (n.type === 'form_response' && n.form_response_id) return `/forms/responses/${n.form_response_id}`
  // Several leads assigned at once: the recipient's own leads.
  if (n.type === 'lead_assigned') return '/leads?assigned=me'
  if (n.conversation_id) return `/inbox?c=${n.conversation_id}`
  return null
}

/**
 * The line a notification shows. A lead notification's title is the
 * lead's name, so it is wrapped in a sentence; others show their title.
 */
export function notificationText(
  n: Pick<Notification, 'type' | 'lead_id' | 'title'>,
  t: (key: 'leadReceived' | 'leadAssigned' | 'formResponse', values: { name: string }) => string,
): string {
  if (n.type === 'lead_received') return t('leadReceived', { name: n.title })
  if (n.type === 'form_response') return t('formResponse', { name: n.title })
  if (n.type === 'lead_assigned' && n.lead_id) return t('leadAssigned', { name: n.title })
  return n.title
}
