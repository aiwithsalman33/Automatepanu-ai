import { describe, expect, it, vi } from 'vitest'
import type { FormSchema } from './schema'
import { confirmationFor, contactFromAnswers, normalisePhone, parseSubmitBody, spamReason, whatsappCtaFor } from './submission'
import { SITEVERIFY_URL, turnstileKeys, verifyTurnstile } from './turnstile'

const schema: FormSchema = {
  sections: [
    {
      id: 's1',
      title: '',
      fields: [
        { id: 'fn', type: 'short_text', label: 'First', maps_to: 'first_name' },
        { id: 'ln', type: 'short_text', label: 'Last', maps_to: 'last_name' },
        { id: 'ph', type: 'phone', label: 'Phone', maps_to: 'phone' },
        { id: 'em', type: 'email', label: 'Email', maps_to: 'email' },
        { id: 'c1', type: 'consent', label: 'WhatsApp me about my enquiry.', whatsapp: true },
        { id: 'c2', type: 'consent', label: 'I accept the terms.' },
      ],
    },
  ],
}

describe('parseSubmitBody', () => {
  it('reads what it knows and drops the rest', () => {
    const b = parseSubmitBody({
      answers: { fn: 'Asha' },
      captcha: 'tok',
      website: '',
      elapsed_ms: 8000,
      utm: { utm_source: ' ig ', evil: 'x' },
      page_url: 'javascript:alert(1)',
      referrer: 'https://google.com/',
      account_id: 'someone-else',
    })
    expect(b).toEqual({
      answers: { fn: 'Asha' },
      captcha: 'tok',
      honeypot: '',
      elapsedMs: 8000,
      utm: { utm_source: 'ig' },
      pageUrl: null,
      referrer: 'https://google.com/',
    })
    expect(parseSubmitBody([])).toBeNull()
    expect(parseSubmitBody('x')).toBeNull()
  })
})

describe('spamReason', () => {
  it('flags a filled honeypot and inhumanly fast submits', () => {
    expect(spamReason({ honeypot: 'http://spam', elapsedMs: 9000 })).toBe('honeypot')
    expect(spamReason({ honeypot: '', elapsedMs: 500 })).toBe('too_fast')
    expect(spamReason({ honeypot: '', elapsedMs: null })).toBe('too_fast')
    expect(spamReason({ honeypot: '', elapsedMs: 4000 })).toBeNull()
  })
})

describe('contactFromAnswers', () => {
  it('builds the contact from the mapped questions', () => {
    const c = contactFromAnswers(
      schema,
      {},
      { fn: 'Asha', ln: 'Rao', ph: '+91 98765 43210', em: 'Asha@Example.com', c1: true, c2: true },
      '91',
    )
    expect(c).toEqual({
      name: 'Asha Rao',
      email: 'asha@example.com',
      phone: '+919876543210',
      phoneRaw: null,
      whatsappConsent: true,
      consentText: 'WhatsApp me about my enquiry.\nI accept the terms.',
    })
  })

  it('keeps an unparseable number as typed and records a refused consent', () => {
    const c = contactFromAnswers(schema, {}, { ph: '12345' }, '91')
    expect(c).toMatchObject({ phone: null, phoneRaw: '12345', whatsappConsent: false, consentText: null, name: null })
  })

  it('normalises numbers from the country picker and typed ones', () => {
    expect(normalisePhone('+1 415 555 0100', '91')).toBe('+14155550100')
    expect(normalisePhone('+44 7911 123456', '91')).toBe('+447911123456')
    expect(normalisePhone('098765 43210', '91')).toBe('+919876543210')
    expect(normalisePhone('+919876543210', '1')).toBe('+919876543210')
  })
})

describe('confirmationFor', () => {
  it('returns the message and only http(s) redirects', () => {
    expect(confirmationFor({ confirmation: { message: ' Thanks! ', redirect_url: 'https://x.com/ok' } }, 'AB12CD34')).toEqual({
      message: 'Thanks!',
      redirect_url: 'https://x.com/ok',
      reference: 'AB12CD34',
      whatsapp: null,
    })
    expect(confirmationFor({ confirmation: { message: '', redirect_url: 'javascript:x' } }, null)).toEqual({
      message: null,
      redirect_url: null,
      reference: null,
      whatsapp: null,
    })
  })
})

describe('whatsappCtaFor', () => {
  const cta = (over: Partial<{ enabled: boolean; text: string; button_label: string; phone: string }> = {}) => ({
    whatsapp_cta: { enabled: true, text: '', button_label: '', phone: '919876543210', ...over },
  })
  const refLine = (r: string) => `Reference: ${r}`

  it('opens wa.me with the business number and the reference in the message', () => {
    const out = whatsappCtaFor(cta({ text: 'Hi, about {{ reference }} please', button_label: ' Chat ' }), 'AB12CD34', 'unused', refLine)
    expect(out).toEqual({ url: `https://wa.me/919876543210?text=${encodeURIComponent('Hi, about AB12CD34 please')}`, label: 'Chat' })
  })

  it('adds the reference when the message has no {{reference}}, and uses the fallback text', () => {
    const url = whatsappCtaFor(cta(), 'AB12CD34', 'Hi! I filled in Enquiry.', refLine)!.url
    expect(decodeURIComponent(url.split('?text=')[1])).toBe('Hi! I filled in Enquiry.\nReference: AB12CD34')
    expect(whatsappCtaFor(cta(), 'AB12CD34', 'x', refLine)!.label).toBeNull()
  })

  it('is off without the switch or a valid number', () => {
    expect(whatsappCtaFor(cta({ enabled: false }), 'AB12CD34', 'x', refLine)).toBeNull()
    for (const phone of ['', '09876543210', '12345']) expect(whatsappCtaFor(cta({ phone }), 'AB12CD34', 'x', refLine)).toBeNull()
  })
})

describe('turnstile', () => {
  it('needs both keys', () => {
    expect(turnstileKeys({ TURNSTILE_SECRET_KEY: 's' })).toBeNull()
    expect(turnstileKeys({ NEXT_PUBLIC_TURNSTILE_SITE_KEY: 'k', TURNSTILE_SECRET_KEY: 's' })).toEqual({ siteKey: 'k', secret: 's' })
  })

  it('asks Cloudflare and fails closed', async () => {
    const ok = vi.fn(async () => Response.json({ success: true }))
    expect(await verifyTurnstile('tok', '203.0.113.7', 'sec', ok as unknown as typeof fetch)).toBe(true)
    const [url, init] = ok.mock.calls[0] as unknown as [string, { body: URLSearchParams }]
    expect(url).toBe(SITEVERIFY_URL)
    expect(Object.fromEntries(init.body)).toEqual({ secret: 'sec', response: 'tok', remoteip: '203.0.113.7' })

    const no = async () => Response.json({ success: false })
    const down = async () => {
      throw new Error('offline')
    }
    expect(await verifyTurnstile('tok', null, 'sec', no as unknown as typeof fetch)).toBe(false)
    expect(await verifyTurnstile('tok', null, 'sec', down as unknown as typeof fetch)).toBe(false)
    expect(await verifyTurnstile('', null, 'sec', ok as unknown as typeof fetch)).toBe(false)
  })
})
