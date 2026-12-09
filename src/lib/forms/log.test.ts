import { describe, expect, it } from 'vitest'
import { logText } from './log'

describe('logText', () => {
  it('keeps the message of errors and error-like objects only', () => {
    expect(logText(new Error('timeout'))).toBe('timeout')
    expect(logText({ message: 'violates check constraint', details: 'Failing row contains (Priya, +919845012345)' })).toBe(
      'violates check constraint',
    )
    expect(logText('plain')).toBe('plain')
    expect(logText({ answers: { name: 'Priya' } })).toBe('unknown error')
    expect(logText(null)).toBe('unknown error')
  })

  it('cuts a message that quotes the row', () => {
    expect(logText(new Error('null value in column "x". Failing row contains (Priya, +9198…)'))).toBe('null value in column "x".')
  })

  it('caps the length', () => {
    expect(logText(new Error('x'.repeat(2000)))).toHaveLength(500)
  })
})
