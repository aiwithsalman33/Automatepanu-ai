import { describe, expect, it } from 'vitest'

import {
  isAiTriggerMode,
  matchesTriggerKeyword,
  normalizeTriggerKeywords,
  shouldAgentAnswer,
} from './trigger'

const base = {
  mode: 'any' as const,
  keywords: [] as string[],
  aiReplyCount: 0,
  messagesInConversation: 5,
  latestCustomerText: 'hello',
}

describe('isAiTriggerMode', () => {
  it('accepts the three modes only', () => {
    expect(isAiTriggerMode('any')).toBe(true)
    expect(isAiTriggerMode('new_conversation')).toBe(true)
    expect(isAiTriggerMode('keyword')).toBe(true)
    expect(isAiTriggerMode('always')).toBe(false)
    expect(isAiTriggerMode(undefined)).toBe(false)
  })
})

describe('normalizeTriggerKeywords', () => {
  it('trims, lower-cases and drops empty and duplicate entries', () => {
    expect(normalizeTriggerKeywords([' Price ', 'price', '', 'Demo'])).toEqual(['price', 'demo'])
  })

  it('caps the count and the length', () => {
    const many = Array.from({ length: 30 }, (_, i) => `k${i}`)
    expect(normalizeTriggerKeywords(many)).toHaveLength(20)
    expect(normalizeTriggerKeywords(['x'.repeat(80)])?.[0]).toHaveLength(40)
  })

  it('rejects anything that is not a list of strings', () => {
    expect(normalizeTriggerKeywords('price')).toBeNull()
    expect(normalizeTriggerKeywords([1])).toBeNull()
  })
})

describe('matchesTriggerKeyword', () => {
  it('matches whole words and phrases, ignoring case', () => {
    expect(matchesTriggerKeyword('What is the PRICE?', ['price'])).toBe(true)
    expect(matchesTriggerKeyword('Book a demo please', ['book a demo'])).toBe(true)
    expect(matchesTriggerKeyword('This is priceless', ['price'])).toBe(false)
  })

  it('works with non-Latin scripts', () => {
    expect(matchesTriggerKeyword('가격 알려주세요', ['가격'])).toBe(true)
  })

  it('treats regex characters literally', () => {
    expect(matchesTriggerKeyword('need c++ help', ['c++'])).toBe(true)
    expect(matchesTriggerKeyword('anything', ['.*'])).toBe(false)
  })
})

describe('shouldAgentAnswer', () => {
  it('answers every chat in "any" mode', () => {
    expect(shouldAgentAnswer(base)).toBe(true)
  })

  it('in "new_conversation" mode answers only the first message', () => {
    expect(shouldAgentAnswer({ ...base, mode: 'new_conversation', messagesInConversation: 1 })).toBe(true)
    expect(shouldAgentAnswer({ ...base, mode: 'new_conversation', messagesInConversation: 4 })).toBe(false)
  })

  it('in "keyword" mode answers only when a keyword is present', () => {
    const k = { ...base, mode: 'keyword' as const, keywords: ['price'] }
    expect(shouldAgentAnswer({ ...k, latestCustomerText: 'price list?' })).toBe(true)
    expect(shouldAgentAnswer({ ...k, latestCustomerText: 'hi there' })).toBe(false)
    expect(shouldAgentAnswer({ ...k, keywords: [], latestCustomerText: 'price' })).toBe(false)
  })

  it('keeps answering a chat it has already replied in', () => {
    expect(
      shouldAgentAnswer({
        ...base,
        mode: 'keyword',
        keywords: ['price'],
        aiReplyCount: 1,
        latestCustomerText: 'thanks',
      }),
    ).toBe(true)
    expect(
      shouldAgentAnswer({ ...base, mode: 'new_conversation', aiReplyCount: 2, messagesInConversation: 9 }),
    ).toBe(true)
  })
})
