// ============================================================
// When the AI agent starts answering a chat (ai_configs.trigger_mode).
// ============================================================

export const AI_TRIGGER_MODES = ['any', 'new_conversation', 'keyword'] as const
export type AiTriggerMode = (typeof AI_TRIGGER_MODES)[number]

export const MAX_TRIGGER_KEYWORDS = 20
export const MAX_TRIGGER_KEYWORD_LENGTH = 40
export const MAX_AGENT_NAME_LENGTH = 60

export function isAiTriggerMode(value: unknown): value is AiTriggerMode {
  return typeof value === 'string' && (AI_TRIGGER_MODES as readonly string[]).includes(value)
}

/**
 * Clean a keyword list from the form: trimmed, lower-cased, empty and
 * duplicate entries dropped, each cut to the length limit and the list to
 * the count limit. Returns null when the input isn't a list of strings.
 */
export function normalizeTriggerKeywords(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null
  const out: string[] = []
  for (const raw of value) {
    if (typeof raw !== 'string') return null
    const k = raw.trim().toLowerCase().slice(0, MAX_TRIGGER_KEYWORD_LENGTH)
    if (k && !out.includes(k)) out.push(k)
    if (out.length === MAX_TRIGGER_KEYWORDS) break
  }
  return out
}

/** True when `text` contains one of `keywords` as a whole word or phrase,
 *  ignoring case ("price" matches "Price?" but not "priceless"). */
export function matchesTriggerKeyword(text: string, keywords: readonly string[]): boolean {
  const haystack = text.toLowerCase()
  return keywords.some((k) => {
    const needle = k.trim().toLowerCase()
    if (!needle) return false
    const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    return new RegExp(`(^|[^\\p{L}\\p{N}])${escaped}($|[^\\p{L}\\p{N}])`, 'u').test(haystack)
  })
}

/**
 * Should the agent answer this inbound message?
 *
 * Once the agent has replied in a chat (`aiReplyCount > 0`) it keeps
 * going there whatever the mode; the reply cap and hand-off still apply
 * elsewhere. Otherwise:
 *   - 'any': yes;
 *   - 'new_conversation': only when the inbound message is the first one
 *     in the conversation (`messagesInConversation <= 1`);
 *   - 'keyword': only when the latest customer message has a keyword. An
 *     empty keyword list never starts the agent.
 */
export function shouldAgentAnswer(args: {
  mode: AiTriggerMode
  keywords: readonly string[]
  aiReplyCount: number
  messagesInConversation: number
  latestCustomerText: string
}): boolean {
  if (args.aiReplyCount > 0) return true
  switch (args.mode) {
    case 'any':
      return true
    case 'new_conversation':
      return args.messagesInConversation <= 1
    case 'keyword':
      return matchesTriggerKeyword(args.latestCustomerText, args.keywords)
  }
}
