import { describe, expect, it } from 'vitest'
import { notificationHref } from './display'

describe('notificationHref', () => {
  it('opens the lead for a new-lead notification and the chat otherwise', () => {
    expect(notificationHref({ type: 'lead_received', lead_id: 'l1', conversation_id: 'c1' })).toBe('/leads?lead=l1')
    expect(notificationHref({ type: 'conversation_assigned', conversation_id: 'c1' })).toBe('/inbox?c=c1')
    expect(notificationHref({ type: 'conversation_assigned' })).toBeNull()
  })
})
