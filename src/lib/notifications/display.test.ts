import { describe, expect, it } from 'vitest'
import { notificationHref, notificationText } from './display'

describe('notificationHref', () => {
  it('opens the lead for a new-lead notification and the chat otherwise', () => {
    expect(notificationHref({ type: 'lead_received', lead_id: 'l1', conversation_id: 'c1' })).toBe('/leads?lead=l1')
    expect(notificationHref({ type: 'conversation_assigned', conversation_id: 'c1' })).toBe('/inbox?c=c1')
    expect(notificationHref({ type: 'conversation_assigned' })).toBeNull()
  })

  it('opens an assigned lead, or the recipient’s leads for a batch', () => {
    expect(notificationHref({ type: 'lead_assigned', lead_id: 'l1' })).toBe('/leads?lead=l1')
    expect(notificationHref({ type: 'lead_assigned' })).toBe('/leads?assigned=me')
  })
})

describe('notificationText', () => {
  const t = (key: string, v: { name: string }) => `${key}:${v.name}`

  it('wraps a lead name in a sentence and shows other titles as they are', () => {
    expect(notificationText({ type: 'lead_received', title: 'Priya' }, t)).toBe('leadReceived:Priya')
    expect(notificationText({ type: 'lead_assigned', lead_id: 'l1', title: 'Priya' }, t)).toBe('leadAssigned:Priya')
    expect(notificationText({ type: 'lead_assigned', title: '3 leads were assigned to you' }, t)).toBe('3 leads were assigned to you')
    expect(notificationText({ type: 'conversation_assigned', title: 'Chat with Ravi' }, t)).toBe('Chat with Ravi')
  })
})

describe('form responses', () => {
  it('open the response on its form and read as a sentence', () => {
    expect(notificationHref({ type: 'form_response', form_response_id: 'r1' })).toBe('/forms/responses/r1')
    expect(notificationHref({ type: 'form_response' })).toBeNull()
    const t = (key: string, v: { name: string }) => `${key}:${v.name}`
    expect(notificationText({ type: 'form_response', title: 'Enquiry — Asha' }, t)).toBe('formResponse:Enquiry — Asha')
  })
})
