/**
 * Forms: the document a form is made of, shared by the builder, the
 * public page and the submit route. Pure, no I/O.
 *
 *   FormSchema   { sections: [{ id, title, description, fields: [...] }] }
 *   FormField    { id, type, label, help, required, placeholder, options,
 *                  validation, maps_to, logic, + per-type settings }
 *   FormSettings what happens with a response (lead, tags, limits …)
 *   FormTheme    how the public page looks
 *
 * Field ids are stable: answers are stored keyed by them
 * (form_responses.answers), so renaming or reordering a question never
 * loses an answer. Sections act as pages with Next / Back.
 *
 * {@link validateAnswers} is the one place a submission is checked: it
 * walks the conditional logic, drops what the logic hides, and builds a
 * zod object for the fields that remain.
 */

import { z } from 'zod'

// ── Field types ─────────────────────────────────────────────────────────

export const FIELD_TYPES = [
  'short_text',
  'paragraph',
  'email',
  'phone',
  'number',
  'date',
  'time',
  'dropdown',
  'multiple_choice',
  'checkboxes',
  'linear_scale',
  'rating',
  'file_upload',
  'consent',
  'heading',
  'description',
  'hidden',
] as const
export type FieldType = (typeof FIELD_TYPES)[number]

/** Types that only show text and collect nothing. */
export const DISPLAY_TYPES: readonly FieldType[] = ['heading', 'description']
/** Types whose answer is one of `options` (by option id). */
export const SINGLE_CHOICE_TYPES: readonly FieldType[] = ['dropdown', 'multiple_choice']
export const CHOICE_TYPES: readonly FieldType[] = ['dropdown', 'multiple_choice', 'checkboxes']

export function isDisplayType(t: FieldType): boolean {
  return DISPLAY_TYPES.includes(t)
}
export function isChoiceType(t: FieldType): boolean {
  return CHOICE_TYPES.includes(t)
}

// ── Limits ──────────────────────────────────────────────────────────────

export const LIMITS = {
  sections: 20,
  fieldsPerForm: 100,
  options: 200,
  label: 500,
  help: 1000,
  optionLabel: 200,
  placeholder: 200,
  shortText: 500,
  /** Paragraph answers are cut off here even when a form allows more. */
  paragraph: 5000,
  logicRules: 20,
  pattern: 200,
  /** Text a user-defined pattern is tested against (bounded backtracking). */
  patternInput: 500,
  fileMaxMb: 25,
  fileMaxFiles: 10,
  uploadToken: 2048,
  hiddenValue: 500,
  title: 200,
  description: 5000,
} as const

const ID = /^[A-Za-z0-9_-]{1,64}$/
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const PARAM = /^[A-Za-z0-9_.-]{1,64}$/

const id = z.string().regex(ID)
const text = (max: number) => z.string().max(max)

// ── Contact mapping ─────────────────────────────────────────────────────

export const CONTACT_TARGETS = ['name', 'first_name', 'last_name', 'phone', 'email', 'company', 'city'] as const
export type ContactTarget = (typeof CONTACT_TARGETS)[number]
export type MapsTo = ContactTarget | { custom_field_id: string }

const mapsToSchema = z.union([
  z.enum(CONTACT_TARGETS),
  z.object({ custom_field_id: z.string().regex(UUID) }).strict(),
])

// ── Conditional logic ───────────────────────────────────────────────────

export const LOGIC_OPS = ['equals', 'not_equals', 'contains', 'is_empty', 'is_not_empty', 'gt', 'lt'] as const
export type LogicOp = (typeof LOGIC_OPS)[number]
export const LOGIC_ACTIONS = ['show', 'hide', 'go_to_section'] as const
export type LogicAction = (typeof LOGIC_ACTIONS)[number]
/** go_to_section target that ends the form (submit). */
export const SUBMIT_TARGET = '__submit__'

const logicRuleSchema = z
  .object({
    when: z
      .object({
        fieldId: id,
        op: z.enum(LOGIC_OPS),
        value: z.union([z.string().max(LIMITS.optionLabel), z.number()]).optional(),
      })
      .strict(),
    then: z.enum(LOGIC_ACTIONS),
    /** A field id for show / hide, a section id (or SUBMIT_TARGET) for go_to_section. */
    target: id,
  })
  .strict()
export type LogicRule = z.infer<typeof logicRuleSchema>

// ── Field ───────────────────────────────────────────────────────────────

const optionSchema = z.object({ id, label: text(LIMITS.optionLabel).min(1) }).strict()
export type FieldOption = z.infer<typeof optionSchema>

const validationSchema = z
  .object({
    min: z.number().finite().optional(),
    max: z.number().finite().optional(),
    minLength: z.number().int().min(0).max(LIMITS.paragraph).optional(),
    maxLength: z.number().int().min(1).max(LIMITS.paragraph).optional(),
    pattern: z.string().max(LIMITS.pattern).optional(),
  })
  .strict()
export type FieldValidation = z.infer<typeof validationSchema>

/** What a file field accepts: groups of MIME types (see FILE_KINDS). */
export const FILE_KINDS = {
  image: ['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/heic'],
  pdf: ['application/pdf'],
  document: [
    'application/msword',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.oasis.opendocument.text',
    'text/plain',
  ],
  spreadsheet: [
    'application/vnd.ms-excel',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'text/csv',
  ],
  audio: ['audio/mpeg', 'audio/ogg', 'audio/mp4', 'audio/aac', 'audio/wav'],
  video: ['video/mp4', 'video/quicktime', 'video/webm'],
} as const
export type FileKind = keyof typeof FILE_KINDS
export const FILE_KIND_NAMES = Object.keys(FILE_KINDS) as FileKind[]

const fieldSchema = z
  .object({
    id,
    type: z.enum(FIELD_TYPES),
    label: text(LIMITS.label),
    help: text(LIMITS.help).optional(),
    required: z.boolean().optional(),
    placeholder: text(LIMITS.placeholder).optional(),
    options: z.array(optionSchema).max(LIMITS.options).optional(),
    validation: validationSchema.optional(),
    maps_to: mapsToSchema.optional(),
    logic: z.array(logicRuleSchema).max(LIMITS.logicRules).optional(),
    /** linear_scale */
    scale: z
      .object({
        min: z.union([z.literal(0), z.literal(1)]),
        max: z.number().int().min(2).max(10),
        minLabel: text(60).optional(),
        maxLabel: text(60).optional(),
      })
      .strict()
      .optional(),
    /** rating: number of stars */
    stars: z.number().int().min(3).max(10).optional(),
    /** file_upload */
    file: z
      .object({
        kinds: z.array(z.enum(FILE_KIND_NAMES as [FileKind, ...FileKind[]])).min(1),
        maxSizeMb: z.number().min(0.1).max(LIMITS.fileMaxMb),
        maxFiles: z.number().int().min(1).max(LIMITS.fileMaxFiles),
      })
      .strict()
      .optional(),
    /** phone: country code (digits) for numbers typed without one */
    defaultCountry: z.string().regex(/^[1-9]\d{0,3}$/).optional(),
    /** hidden: the URL parameter that fills it (?utm_source=…) */
    param: z.string().regex(PARAM).optional(),
    /** consent: this consent is the WhatsApp opt-in */
    whatsapp: z.boolean().optional(),
  })
  .strict()
export type FormField = z.infer<typeof fieldSchema>

// ── Section + form ──────────────────────────────────────────────────────

const sectionSchema = z
  .object({
    id,
    title: text(LIMITS.title).optional(),
    description: text(LIMITS.description).optional(),
    fields: z.array(fieldSchema).max(LIMITS.fieldsPerForm),
  })
  .strict()
export type FormSection = z.infer<typeof sectionSchema>

export const formSchemaSchema = z
  .object({ sections: z.array(sectionSchema).max(LIMITS.sections) })
  .strict()
  .superRefine((doc, ctx) => {
    const seen = new Set<string>()
    let count = 0
    for (const s of doc.sections) {
      if (seen.has(s.id)) ctx.addIssue({ code: 'custom', message: 'duplicate_id', path: ['sections', s.id] })
      seen.add(s.id)
      for (const f of s.fields) {
        count++
        if (seen.has(f.id)) ctx.addIssue({ code: 'custom', message: 'duplicate_id', path: ['fields', f.id] })
        seen.add(f.id)
      }
    }
    if (count > LIMITS.fieldsPerForm) ctx.addIssue({ code: 'custom', message: 'too_many_fields' })
  })
export type FormSchema = z.infer<typeof formSchemaSchema>

export function emptySchema(): FormSchema {
  return { sections: [{ id: newId(), title: '', fields: [] }] }
}

/** Parse a stored or posted schema; null when it isn't a valid form. */
export function parseFormSchema(raw: unknown): FormSchema | null {
  const r = formSchemaSchema.safeParse(raw)
  return r.success ? r.data : null
}

// ── Settings + theme ────────────────────────────────────────────────────

export const FORM_LANGUAGES = ['en', 'es', 'ko', 'pt'] as const
export type FormLanguage = (typeof FORM_LANGUAGES)[number]

const httpUrl = z
  .string()
  .max(2000)
  .refine((v) => isHttpUrl(v), { message: 'invalid_url' })

export const formSettingsSchema = z
  .object({
    /** Overrides which fields are the name / phone / email (else `maps_to`). */
    collect_contact: z
      .object({ name: id.optional(), phone: id.optional(), email: id.optional() })
      .strict()
      .optional(),
    create_lead: z.boolean().default(true),
    default_tags: z.array(z.string().regex(UUID)).max(20).default([]),
    /** 'auto' = the Leads auto-assign rotation; 'none'; or a member's user id. */
    assign_to: z.union([z.literal('auto'), z.literal('none'), z.string().regex(UUID)]).default('auto'),
    limit_one_per: z.enum(['none', 'phone', 'email']).default('none'),
    /** With limit_one_per: refuse a second response, or replace the first. */
    duplicate_action: z.enum(['reject', 'update']).default('reject'),
    close_at: z.iso.datetime({ offset: true }).nullable().default(null),
    max_responses: z.number().int().min(1).max(1_000_000).nullable().default(null),
    confirmation: z
      .object({
        message: text(2000).default(''),
        redirect_url: httpUrl.nullable().default(null),
      })
      .strict()
      .default({ message: '', redirect_url: null }),
    whatsapp_cta: z
      .object({
        enabled: z.boolean().default(false),
        /** Prefilled message; {{reference}} is replaced with the response's reference. */
        text: text(500).default(''),
        button_label: text(60).default(''),
        /** The business's WhatsApp number, digits only with the country code ('' = not set yet). */
        phone: z.string().regex(/^[0-9]{0,15}$/).default(''),
      })
      .strict()
      .default({ enabled: false, text: '', button_label: '', phone: '' }),
    notify: z
      .object({
        in_app: z.boolean().default(true),
        email: z.boolean().default(false),
        /** Empty = every owner, admin and agent. */
        member_ids: z.array(z.string().regex(UUID)).max(50).default([]),
      })
      .strict()
      .default({ in_app: true, email: false, member_ids: [] }),
    language: z.enum(FORM_LANGUAGES).default('en'),
    require_captcha: z.boolean().default(true),
    privacy_url: httpUrl.nullable().default(null),
    /** What the data is for, shown above the submit button (DPDP notice). */
    purpose_text: text(1000).default(''),
    allow_indexing: z.boolean().default(false),
    /** Delete responses older than this many days; null = keep. */
    retention_days: z.number().int().min(1).max(3650).nullable().default(null),
  })
  .strict()
export type FormSettings = z.infer<typeof formSettingsSchema>

export function defaultSettings(): FormSettings {
  return formSettingsSchema.parse({})
}

/** Stored settings with defaults filled in; unknown or broken keys fall back to defaults. */
export function parseFormSettings(raw: unknown): FormSettings {
  const r = formSettingsSchema.safeParse(raw ?? {})
  if (r.success) return r.data
  // Keep what's valid, key by key, so one bad value doesn't reset the rest.
  const out: Record<string, unknown> = {}
  const src = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const shape = formSettingsSchema.shape
  for (const key of Object.keys(shape) as (keyof typeof shape)[]) {
    const one = shape[key].safeParse(src[key])
    if (one.success) out[key] = one.data
  }
  return formSettingsSchema.parse(out)
}

const HEX = /^#[0-9a-f]{6}$/i

export const formThemeSchema = z
  .object({
    accent: z.string().regex(HEX).optional(),
    logo_url: httpUrl.optional(),
    cover_url: httpUrl.optional(),
    button_text: text(40).optional(),
  })
  .strict()
export type FormTheme = z.infer<typeof formThemeSchema>

export function parseFormTheme(raw: unknown): FormTheme {
  const r = formThemeSchema.safeParse(raw ?? {})
  return r.success ? r.data : {}
}

// ── Ids ─────────────────────────────────────────────────────────────────

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-'

function randomString(length: number, alphabet = ALPHABET): string {
  const bytes = new Uint8Array(length)
  globalThis.crypto.getRandomValues(bytes)
  let out = ''
  // 64 / 36 letters: masking (64) is unbiased; modulo on 36 is close enough for a reference.
  for (const b of bytes) out += alphabet[b % alphabet.length]
  return out
}

/** A stable field / section / option id. */
export function newId(): string {
  return randomString(10)
}

/** The form's public link id: 16 URL-safe characters (96 bits). */
export function newPublicId(): string {
  return randomString(16)
}

export const PUBLIC_ID = /^[A-Za-z0-9_-]{12,32}$/

const REFERENCE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
/** A response's reference: 8 characters, no look-alikes (0/O, 1/I). */
export function newReference(): string {
  return randomString(8, REFERENCE_ALPHABET)
}

// ── Helpers ─────────────────────────────────────────────────────────────

/** A number wa.me accepts: country code + number, digits only, no leading 0. */
export function isWhatsAppNumber(v: string | null | undefined): v is string {
  return typeof v === 'string' && /^[1-9][0-9]{6,14}$/.test(v)
}

export function isHttpUrl(v: string): boolean {
  try {
    const u = new URL(v)
    return u.protocol === 'https:' || u.protocol === 'http:'
  } catch {
    return false
  }
}

export function allFields(schema: FormSchema): FormField[] {
  return schema.sections.flatMap((s) => s.fields)
}

export function findField(schema: FormSchema, fieldId: string): FormField | undefined {
  return allFields(schema).find((f) => f.id === fieldId)
}

/** Fields that collect an answer (no headings / descriptions). */
export function answerFields(schema: FormSchema): FormField[] {
  return allFields(schema).filter((f) => !isDisplayType(f.type))
}

/**
 * User-defined patterns run on public input, so they must not be able
 * to backtrack forever: no nested quantifiers like (a+)+, no
 * backreferences, bounded length, and they must compile.
 */
export function isSafePattern(pattern: string): boolean {
  if (!pattern || pattern.length > LIMITS.pattern) return false
  if (/\\[1-9]|\\k</.test(pattern)) return false
  // A repeated group that itself repeats or alternates: (a+)+, (a|aa)*, (\d{2})+.
  if (/\((?:[^()\\]|\\.)*[+*}|](?:[^()\\]|\\.)*\)\s*[+*{]/.test(pattern)) return false
  // A repeated group with a group inside: ((a)+)+.
  if (/\([^)]*\([^)]*\)[^)]*\)\s*[+*{]/.test(pattern)) return false
  try {
    new RegExp(pattern, 'u')
    return true
  } catch {
    return false
  }
}

// ── Logic ───────────────────────────────────────────────────────────────

export type AnswerValue = string | number | boolean | string[]
export type Answers = Record<string, AnswerValue | undefined>

function isEmpty(v: AnswerValue | undefined): boolean {
  if (v === undefined || v === null) return true
  if (typeof v === 'string') return v.trim() === ''
  if (Array.isArray(v)) return v.length === 0
  if (typeof v === 'boolean') return v === false
  return false
}

export function ruleMatches(rule: LogicRule, answers: Answers): boolean {
  const v = answers[rule.when.fieldId]
  const want = rule.when.value
  switch (rule.when.op) {
    case 'is_empty':
      return isEmpty(v)
    case 'is_not_empty':
      return !isEmpty(v)
    case 'equals':
      if (Array.isArray(v)) return v.length === 1 && v[0] === String(want)
      return v !== undefined && String(v) === String(want)
    case 'not_equals':
      if (Array.isArray(v)) return !(v.length === 1 && v[0] === String(want))
      return v === undefined || String(v) !== String(want)
    case 'contains':
      if (Array.isArray(v)) return v.includes(String(want))
      return typeof v === 'string' && want !== undefined && v.toLowerCase().includes(String(want).toLowerCase())
    case 'gt':
    case 'lt': {
      const a = typeof v === 'number' ? v : Number(v)
      const b = Number(want)
      if (v === undefined || v === '' || !Number.isFinite(a) || !Number.isFinite(b)) return false
      return rule.when.op === 'gt' ? a > b : a < b
    }
  }
}

export interface LogicResult {
  /** Sections the person goes through, in order. */
  path: string[]
  /** Fields shown on those sections (display items included). */
  visible: Set<string>
}

/**
 * Walk the form the way the person does. Within a section, a field
 * targeted by a `show` rule is hidden until one of those rules matches; a
 * `hide` rule that matches hides it. After a section, the first matching
 * `go_to_section` rule on one of its visible fields picks the next
 * section (or the end); otherwise the next one in order. Loops are cut
 * off: a section is visited at most once.
 */
export function evaluateLogic(schema: FormSchema, answers: Answers): LogicResult {
  const rules = allFields(schema).flatMap((f) =>
    (f.logic ?? []).map((r) => ({ ...r, when: { ...r.when, fieldId: r.when.fieldId || f.id }, owner: f.id })),
  )
  const showTargets = new Set(rules.filter((r) => r.then === 'show').map((r) => r.target))
  const shownBy = new Set(rules.filter((r) => r.then === 'show' && ruleMatches(r, answers)).map((r) => r.target))
  const hiddenBy = new Set(rules.filter((r) => r.then === 'hide' && ruleMatches(r, answers)).map((r) => r.target))
  const fieldVisible = (fid: string) => (!showTargets.has(fid) || shownBy.has(fid)) && !hiddenBy.has(fid)

  const index = new Map(schema.sections.map((s, i) => [s.id, i]))
  const path: string[] = []
  const visible = new Set<string>()
  let i = schema.sections.length ? 0 : -1
  while (i >= 0 && i < schema.sections.length && !path.includes(schema.sections[i].id)) {
    const section = schema.sections[i]
    path.push(section.id)
    const shown = section.fields.filter((f) => fieldVisible(f.id))
    for (const f of shown) visible.add(f.id)
    const ownIds = new Set(shown.map((f) => f.id))
    const jump = rules.find((r) => r.then === 'go_to_section' && ownIds.has(r.owner) && ruleMatches(r, answers))
    if (jump) {
      if (jump.target === SUBMIT_TARGET) break
      i = index.get(jump.target) ?? i + 1
    } else i += 1
  }
  return { path, visible }
}

/** The next section after `sectionId` for these answers, or null at the end. */
export function nextSection(schema: FormSchema, sectionId: string, answers: Answers): string | null {
  const { path } = evaluateLogic(schema, answers)
  const at = path.indexOf(sectionId)
  return at >= 0 && at + 1 < path.length ? path[at + 1] : null
}

// ── Answer validation ───────────────────────────────────────────────────

export const ANSWER_ERRORS = [
  'required',
  'invalid',
  'too_short',
  'too_long',
  'too_small',
  'too_large',
  'pattern',
  'invalid_option',
  'too_many',
  'too_few',
] as const
export type AnswerError = (typeof ANSWER_ERRORS)[number]

const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,253}\.[^\s@]{2,63}$/
const PHONE = /^\+?[0-9\s().-]{6,24}$/
const DATE = /^\d{4}-\d{2}-\d{2}$/
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/

function trimmed(v: unknown): unknown {
  return typeof v === 'string' ? v.trim() : v
}

/** A zod schema for one field's answer. Messages are AnswerError codes. */
export function answerSchema(field: FormField): z.ZodType<AnswerValue | undefined> {
  const v = field.validation ?? {}
  const required = Boolean(field.required)
  // Blank (empty string, null, empty list) counts as no answer.
  const optional = <T extends z.ZodType>(s: T) =>
    z.preprocess(
      (x) => {
        const t = trimmed(x)
        return t === '' || t === null || (Array.isArray(t) && t.length === 0) ? undefined : t
      },
      required ? z.any().refine((x) => x !== undefined, { error: 'required' }).pipe(s) : s.optional(),
    ) as unknown as z.ZodType<AnswerValue | undefined>
  const req = { error: (iss: { input: unknown }) => (iss.input === undefined ? 'required' : 'invalid') }

  const textOf = (hardMax: number) => {
    const max = Math.min(v.maxLength ?? hardMax, hardMax)
    let s = z.string(req).max(max, 'too_long')
    if (v.minLength) s = s.min(v.minLength, 'too_short')
    if (v.pattern && isSafePattern(v.pattern)) {
      const re = new RegExp(v.pattern, 'u')
      s = s.refine((x) => x.length <= LIMITS.patternInput && re.test(x), 'pattern') as unknown as typeof s
    }
    return s
  }
  const options = new Set((field.options ?? []).map((o) => o.id))

  switch (field.type) {
    case 'short_text':
      return optional(textOf(LIMITS.shortText))
    case 'paragraph':
      return optional(textOf(LIMITS.paragraph))
    case 'email':
      return optional(z.string(req).max(320, 'too_long').regex(EMAIL, 'invalid').transform((x) => x.toLowerCase()))
    case 'phone':
      return optional(z.string(req).regex(PHONE, 'invalid'))
    case 'hidden':
      return optional(z.string(req).max(LIMITS.hiddenValue, 'too_long'))
    case 'date':
      return optional(z.string(req).regex(DATE, 'invalid').refine((x) => !Number.isNaN(Date.parse(`${x}T00:00:00Z`)), 'invalid'))
    case 'time':
      return optional(z.string(req).regex(TIME, 'invalid'))
    case 'number': {
      let n = z.coerce.number(req).refine(Number.isFinite, 'invalid') as unknown as z.ZodNumber
      if (v.min !== undefined) n = n.min(v.min, 'too_small')
      if (v.max !== undefined) n = n.max(v.max, 'too_large')
      return optional(n)
    }
    case 'linear_scale': {
      const lo = field.scale?.min ?? 1
      const hi = field.scale?.max ?? 5
      return optional(z.coerce.number(req).int('invalid').min(lo, 'too_small').max(hi, 'too_large'))
    }
    case 'rating':
      return optional(z.coerce.number(req).int('invalid').min(1, 'too_small').max(field.stars ?? 5, 'too_large'))
    case 'dropdown':
    case 'multiple_choice':
      return optional(z.string(req).refine((x) => options.has(x), 'invalid_option'))
    case 'checkboxes': {
      let a = z
        .array(z.string().refine((x) => options.has(x), 'invalid_option'), req)
        .transform((xs) => [...new Set(xs)])
      if (v.min !== undefined) a = a.refine((xs) => xs.length >= v.min!, 'too_few') as unknown as typeof a
      if (v.max !== undefined) a = a.refine((xs) => xs.length <= v.max!, 'too_many') as unknown as typeof a
      return optional(a)
    }
    case 'file_upload':
      return optional(
        z
          .array(z.string().max(LIMITS.uploadToken, 'invalid'), req)
          .max(field.file?.maxFiles ?? 1, 'too_many'),
      )
    case 'consent':
      // A required consent must be ticked; an optional one is true or absent.
      return z.preprocess(
        (x) => (x === true || x === 'true' || x === 'on' ? true : undefined),
        required ? z.literal(true, { error: 'required' }) : z.literal(true).optional(),
      ) as unknown as z.ZodType<AnswerValue | undefined>
    case 'heading':
    case 'description':
      return z.undefined().optional() as unknown as z.ZodType<AnswerValue | undefined>
  }
}

export type ValidateResult =
  | { ok: true; answers: Record<string, AnswerValue>; path: string[] }
  | { ok: false; errors: Record<string, AnswerError> }

/**
 * Check a submission against a published schema. Unknown keys are
 * dropped, strings trimmed, fields hidden by logic (or on skipped
 * sections) dropped and not required. Hidden-type fields are kept: they
 * come from the URL.
 */
export function validateAnswers(schema: FormSchema, raw: unknown): ValidateResult {
  const input: Answers =
    raw && typeof raw === 'object' && !Array.isArray(raw) ? { ...(raw as Answers) } : {}
  // Logic reads the raw choice values; they are validated right after.
  const { path, visible } = evaluateLogic(schema, input)
  const shape: Record<string, z.ZodType> = {}
  for (const f of answerFields(schema)) {
    if (f.type === 'hidden' || visible.has(f.id)) shape[f.id] = answerSchema(f)
  }
  const result = z.object(shape).strip().safeParse(input)
  if (!result.success) {
    const errors: Record<string, AnswerError> = {}
    for (const issue of result.error.issues) {
      const key = String(issue.path[0] ?? '')
      if (!key || errors[key]) continue
      const code = (ANSWER_ERRORS as readonly string[]).includes(issue.message) ? (issue.message as AnswerError) : 'invalid'
      errors[key] = code
    }
    return { ok: false, errors }
  }
  const answers: Record<string, AnswerValue> = {}
  for (const [k, val] of Object.entries(result.data as Record<string, AnswerValue | undefined>)) {
    if (val !== undefined) answers[k] = val
  }
  return { ok: true, answers, path }
}

// ── Publish checks ──────────────────────────────────────────────────────

export type PublishIssue =
  | { code: 'no_fields' }
  | { code: 'no_contact_field' }
  | { code: 'contact_field_unmapped' }
  | { code: 'consent_required' }
  | { code: 'whatsapp_cta_phone' }
  | { code: 'empty_options'; fieldId: string }
  | { code: 'empty_label'; fieldId: string }
  | { code: 'duplicate_id'; id: string }
  | { code: 'unsafe_pattern'; fieldId: string }
  | { code: 'bad_logic'; fieldId: string }
  | { code: 'missing_file_settings'; fieldId: string }

export interface PublishContext {
  /** A WhatsApp automation that needs consent is attached to this form. */
  needsConsent?: boolean
}

/** Field ids for the contact's name / phone / email: the settings' override, else maps_to. */
export function contactFieldIds(schema: FormSchema, settings: Pick<FormSettings, 'collect_contact'>) {
  const fields = answerFields(schema)
  const byMap = (t: ContactTarget) => fields.find((f) => f.maps_to === t)?.id
  const exists = (fid: string | undefined) => (fid && fields.some((f) => f.id === fid) ? fid : undefined)
  return {
    name: exists(settings.collect_contact?.name) ?? byMap('name'),
    phone: exists(settings.collect_contact?.phone) ?? byMap('phone'),
    email: exists(settings.collect_contact?.email) ?? byMap('email'),
  }
}

/** Everything that must be fixed before Publish. Empty = ready. */
export function publishIssues(schema: FormSchema, settings: FormSettings, ctx: PublishContext = {}): PublishIssue[] {
  const issues: PublishIssue[] = []
  const fields = allFields(schema)
  const answering = answerFields(schema)
  if (answering.filter((f) => f.type !== 'hidden').length === 0) issues.push({ code: 'no_fields' })

  const seen = new Set<string>()
  for (const s of schema.sections) {
    if (seen.has(s.id)) issues.push({ code: 'duplicate_id', id: s.id })
    seen.add(s.id)
  }
  const fieldIds = new Set<string>()
  for (const f of fields) {
    if (seen.has(f.id)) issues.push({ code: 'duplicate_id', id: f.id })
    seen.add(f.id)
    fieldIds.add(f.id)
  }

  const sectionIds = new Set(schema.sections.map((s) => s.id))
  for (const f of fields) {
    if (f.type !== 'description' && f.type !== 'hidden' && !f.label.trim()) issues.push({ code: 'empty_label', fieldId: f.id })
    if (isChoiceType(f.type)) {
      const opts = f.options ?? []
      if (opts.length === 0 || opts.some((o) => !o.label.trim()) || new Set(opts.map((o) => o.id)).size !== opts.length) {
        issues.push({ code: 'empty_options', fieldId: f.id })
      }
    }
    if (f.validation?.pattern && !isSafePattern(f.validation.pattern)) issues.push({ code: 'unsafe_pattern', fieldId: f.id })
    if (f.type === 'file_upload' && !f.file) issues.push({ code: 'missing_file_settings', fieldId: f.id })
    for (const r of f.logic ?? []) {
      const sourceOk = fieldIds.has(r.when.fieldId)
      const targetOk =
        r.then === 'go_to_section' ? r.target === SUBMIT_TARGET || sectionIds.has(r.target) : fieldIds.has(r.target)
      if (!sourceOk || !targetOk) {
        issues.push({ code: 'bad_logic', fieldId: f.id })
        break
      }
    }
  }

  if (settings.create_lead) {
    const hasContactType = answering.some((f) => f.type === 'phone' || f.type === 'email')
    const ids = contactFieldIds(schema, settings)
    if (!hasContactType) issues.push({ code: 'no_contact_field' })
    else if (!ids.phone && !ids.email) issues.push({ code: 'contact_field_unmapped' })
  }
  if (ctx.needsConsent && !answering.some((f) => f.type === 'consent' && f.whatsapp)) issues.push({ code: 'consent_required' })
  if (settings.whatsapp_cta.enabled && !isWhatsAppNumber(settings.whatsapp_cta.phone)) issues.push({ code: 'whatsapp_cta_phone' })
  return issues
}

/** Answer fields in `published` that `draft` no longer has (old responses keep their answers). */
export function removedFields(published: FormSchema | null, draft: FormSchema): FormField[] {
  if (!published) return []
  const keep = new Set(answerFields(draft).map((f) => f.id))
  return answerFields(published).filter((f) => !keep.has(f.id))
}
