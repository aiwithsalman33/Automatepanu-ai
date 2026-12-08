import { describe, expect, it } from 'vitest'
import { EMBED_MESSAGE, embedSnippet, isEmbedHeightMessage, readUtm } from './embed'
import { copyTitle, formOpenState, hasUnpublishedChanges, parseCreateBody, parsePatchBody, publicFormUrl, stableStringify } from './forms-api'
import { emptySchema } from './schema'

describe('embedSnippet', () => {
  const html = embedSnippet('https://chat.example.com', 'AbCdEfGhIjKl1234', 'Contact "us" <now>')

  it('points the iframe at the embed variant and escapes the title', () => {
    expect(html).toContain('src="https://chat.example.com/f/AbCdEfGhIjKl1234?embed=1"')
    expect(html).toContain('title="Contact &quot;us&quot; &lt;now&gt;"')
    expect(html).toContain('data-form-id="AbCdEfGhIjKl1234"')
  })

  it('only trusts messages from the app origin', () => {
    expect(html).toContain('e.origin!=="https://chat.example.com"')
    expect(html).toContain(JSON.stringify(EMBED_MESSAGE))
  })
})

describe('isEmbedHeightMessage', () => {
  it('accepts only well-formed height messages', () => {
    expect(isEmbedHeightMessage({ type: EMBED_MESSAGE, id: 'x', height: 500 })).toBe(true)
    expect(isEmbedHeightMessage({ type: EMBED_MESSAGE, id: 'x', height: Infinity })).toBe(false)
    expect(isEmbedHeightMessage({ type: 'other', id: 'x', height: 1 })).toBe(false)
    expect(isEmbedHeightMessage(null)).toBe(false)
  })
})

describe('readUtm', () => {
  it('keeps known keys, trimmed and capped', () => {
    const p = new URLSearchParams({ utm_source: ' instagram ', ref: 'reel12', other: 'x', utm_term: 'y'.repeat(300) })
    const utm = readUtm(p)
    expect(utm).toMatchObject({ utm_source: 'instagram', ref: 'reel12' })
    expect(utm).not.toHaveProperty('other')
    expect(utm.utm_term).toHaveLength(200)
  })
})

describe('forms-api bodies', () => {
  it('create needs a title; schema and settings are optional but validated', () => {
    expect(parseCreateBody({})).toEqual({ error: 'invalidTitle' })
    expect(parseCreateBody({ title: '  ' })).toEqual({ error: 'invalidTitle' })
    expect(parseCreateBody({ title: 'A', schema: { sections: 'x' } })).toEqual({ error: 'invalidSchema' })
    expect(parseCreateBody({ title: 'A', settings: { language: 'xx' } })).toEqual({ error: 'invalidSettings' })
    const ok = parseCreateBody({ title: '  Contact   us ' })
    expect('error' in ok ? null : ok.title).toBe('Contact us')
  })

  it('patch accepts any editable part and nothing else', () => {
    expect(parsePatchBody({})).toEqual({ error: 'invalidBody' })
    expect(parsePatchBody({ status: 'published' })).toEqual({ error: 'invalidBody' })
    expect(parsePatchBody({ title: 'x'.repeat(201) })).toEqual({ error: 'invalidTitle' })
    expect(parsePatchBody({ description: null })).toEqual({ description: null })
    expect(parsePatchBody({ theme: { accent: 'red' } })).toEqual({ error: 'invalidTheme' })
  })
})

describe('forms-api helpers', () => {
  it('compares schemas regardless of key order', () => {
    const a = { sections: [{ id: 's', title: 'x', fields: [] }] }
    const b = { sections: [{ fields: [], title: 'x', id: 's' }] }
    expect(stableStringify(a)).toBe(stableStringify(b))
    expect(hasUnpublishedChanges(a, b)).toBe(false)
    expect(hasUnpublishedChanges(emptySchema(), null)).toBe(true)
  })

  it('builds copy titles and public links', () => {
    expect(copyTitle('Form', 'copy')).toBe('Form (copy)')
    expect(copyTitle('x'.repeat(200), 'copy')).toHaveLength(200)
    expect(publicFormUrl('https://a.test', 'abcDEF123456', { utm_source: 'ig', ref: '' })).toBe('https://a.test/f/abcDEF123456?utm_source=ig')
  })

  it('knows when a form takes responses', () => {
    const settings = { close_at: null, max_responses: null }
    expect(formOpenState({ status: 'draft', response_count: 0, settings })).toBe('draft')
    expect(formOpenState({ status: 'closed', response_count: 0, settings })).toBe('closed')
    expect(formOpenState({ status: 'published', response_count: 0, settings })).toBe('open')
    expect(formOpenState({ status: 'published', response_count: 5, settings: { ...settings, max_responses: 5 } })).toBe('full')
    expect(
      formOpenState({ status: 'published', response_count: 0, settings: { ...settings, close_at: '2026-01-01T00:00:00Z' } }, new Date('2026-06-01')),
    ).toBe('expired')
  })
})
