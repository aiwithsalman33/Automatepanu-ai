/**
 * Test-only: a small in-memory stand-in for the PostgREST client, with
 * enough of the query builder for the Meta service code (eq, neq, in,
 * gte, lte, lt, ilike, is, not, or, order, limit, select-after-write,
 * select with { count, head }, upsert (incl. ignoreDuplicates),
 * maybeSingle, single) and the one unique index that matters (a Page can be selected
 * by only one workspace). Not imported by app code.
 */
import type { DbClient } from '@/lib/db/server'

export type Row = Record<string, unknown>
export type Tables = Record<string, Row[]>

type Filter = (r: Row) => boolean

function cmp(a: unknown, b: unknown): number {
  if (a === b) return 0
  if (a == null) return -1
  if (b == null) return 1
  const ta = typeof a === 'string' ? Date.parse(a) : NaN
  const tb = typeof b === 'string' ? Date.parse(b) : NaN
  if (!Number.isNaN(ta) && !Number.isNaN(tb) && /\d{4}-\d{2}-\d{2}/.test(String(a))) return ta - tb
  return String(a) < String(b) ? -1 : 1
}

/** A column, or one key of a JSON column (`settings->retention_days`, `settings->>x`). */
function val(r: Row, k: string): unknown {
  const m = /^(\w+)->>?(\w+)$/.exec(k)
  if (!m) return r[k]
  const obj = r[m[1]]
  return obj && typeof obj === 'object' ? (obj as Row)[m[2]] : undefined
}

/** SQL LIKE / ILIKE (case-insensitive) with backslash escapes. */
function likeToRegex(pattern: string): RegExp {
  const esc = (c: string) => c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  let re = ''
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i]
    if (c === '\\' && i + 1 < pattern.length) re += esc(pattern[++i])
    else if (c === '%') re += '.*'
    else if (c === '_') re += '.'
    else re += esc(c)
  }
  return new RegExp(`^${re}$`, 'i')
}

/** Split on top-level commas, leaving `and(...)` groups and "quoted" values whole. */
function splitTop(expr: string): string[] {
  const out: string[] = []
  let depth = 0
  let quoted = false
  let cur = ''
  for (const c of expr) {
    if (c === '"') quoted = !quoted
    else if (!quoted && c === '(') depth++
    else if (!quoted && c === ')') depth--
    if (c === ',' && depth === 0 && !quoted) {
      out.push(cur)
      cur = ''
    } else cur += c
  }
  out.push(cur)
  return out
}

/**
 * PostgREST logic-tree syntax, the subset we use: `col.is.null`,
 * `col.not.is.null`, `col.(eq|lt|lte|gt|gte).v`, `col.ilike.*x*`, nested
 * `and(...)` / `or(...)`, and "double-quoted" values.
 */
function parseOr(expr: string, mode: 'or' | 'and' = 'or'): Filter {
  const tests = splitTop(expr).map((p): Filter => {
    const group = /^(and|or)\((.*)\)$/.exec(p)
    if (group) return parseOr(group[2], group[1] as 'and' | 'or')
    const [col, op, ...rest] = p.split('.')
    let v = rest.join('.')
    if (v.startsWith('"') && v.endsWith('"')) v = v.slice(1, -1)
    return (r: Row) => {
      const x = r[col]
      if (op === 'not') return v === 'is.null' ? x != null : false
      if (op === 'is') return v === 'null' ? x == null : String(x) === v
      if (x == null) return false
      if (op === 'eq') return String(x) === v
      if (op === 'in') return v.replace(/^\(|\)$/g, '').split(',').includes(String(x))
      if (op === 'ilike') return likeToRegex(v.replace(/\*/g, '%')).test(String(x))
      if (op === 'lt') return cmp(x, v) < 0
      if (op === 'lte') return cmp(x, v) <= 0
      if (op === 'gt') return cmp(x, v) > 0
      if (op === 'gte') return cmp(x, v) >= 0
      return false
    }
  })
  return mode === 'or' ? (r) => tests.some((t) => t(r)) : (r) => tests.every((t) => t(r))
}

export interface FakeDb {
  db: DbClient
  tables: Tables
  /** Calls to db.rpc(name, args). */
  rpcCalls: { fn: string; args: Record<string, unknown> | undefined }[]
}

export function makeFakeDb(tables: Tables = {}, rpc: Record<string, (args: Record<string, unknown> | undefined) => unknown> = {}): FakeDb {
  let seq = 0
  // UUID-shaped, like Postgres ids: code under test may check the shape.
  const newId = () => `00000000-0000-4000-8000-${String(++seq).padStart(12, '0')}`
  const rpcCalls: FakeDb['rpcCalls'] = []

  function builder(table: string) {
    const filters: Filter[] = []
    let op: 'select' | 'update' | 'delete' | 'insert' | 'upsert' = 'select'
    let patch: Row = {}
    let inserted: Row[] = []
    let onConflict: string[] = []
    const orders: { col: string; asc: boolean; nullsFirst: boolean }[] = []
    let limit: number | null = null
    let returning = false
    let ignoreDuplicates = false
    let counting: { head: boolean } | null = null
    let usedOr = false

    const rows = () => (tables[table] ??= [])
    const matching = () => rows().filter((r) => filters.every((f) => f(r)))

    function uniqueViolation(): { message: string; code: string } | null {
      if (table !== 'meta_pages') return null
      const ids = rows().filter((r) => r.is_selected).map((r) => r.page_id)
      return new Set(ids).size !== ids.length
        ? { message: 'duplicate key value violates unique constraint "meta_pages_selected_page_uniq"', code: '23505' }
        : null
    }

    function run(): { data: unknown; error: unknown } {
      if (op === 'select') {
        let out = matching()
        if (orders.length) {
          out = [...out].sort((a, b) => {
            for (const { col, asc, nullsFirst } of orders) {
              if (a[col] == null && b[col] == null) continue
              if (a[col] == null) return nullsFirst ? -1 : 1
              if (b[col] == null) return nullsFirst ? 1 : -1
              const c = cmp(a[col], b[col])
              if (c !== 0) return c * (asc ? 1 : -1)
            }
            return 0
          })
        }
        if (limit !== null) out = out.slice(0, limit)
        if (counting) return { data: counting.head ? null : out, count: out.length, error: null } as { data: unknown; error: unknown }
        return { data: out, error: null }
      }
      if (op === 'delete') {
        const before = rows().length
        tables[table] = rows().filter((r) => !filters.every((f) => f(r)))
        if (counting) return { data: null, count: before - tables[table].length, error: null } as { data: unknown; error: unknown }
        return { data: null, error: null }
      }
      if (op === 'update') {
        // PostgREST 12 re-applies an or() filter to the rows an update
        // returns, which carry only the selected columns, so the real
        // server answers 42703. Fail the same way here.
        if (usedOr && returning) {
          return { data: null, error: { code: '42703', message: `column ${table}.<or filter> does not exist (update + or + select)` } }
        }
        const targets = matching()
        const before = targets.map((r) => ({ ...r }))
        targets.forEach((r) => Object.assign(r, patch))
        const err = uniqueViolation()
        if (err) {
          targets.forEach((r, i) => Object.assign(r, before[i]))
          return { data: null, error: err }
        }
        if (counting) return { data: returning ? targets : null, count: targets.length, error: null } as { data: unknown; error: unknown }
        return { data: returning ? targets : null, error: null }
      }
      if (op === 'insert') {
        const made = inserted.map((r) => ({ id: newId(), is_selected: false, ...r }))
        rows().push(...made)
        return { data: made, error: null }
      }
      const written: Row[] = []
      for (const r of inserted) {
        const hit = rows().find((x) => onConflict.every((k) => x[k] === r[k]))
        if (hit) {
          if (ignoreDuplicates) continue
          Object.assign(hit, r)
          written.push(hit)
        } else {
          const made = { id: newId(), is_selected: false, leadgen_subscribed_at: null, last_error: null, ...r }
          rows().push(made)
          written.push(made)
        }
      }
      return { data: returning ? written : null, error: null }
    }

    const b: Record<string, unknown> = {
      select: (_cols?: string, o?: { count?: string; head?: boolean }) => (
        (returning = op !== 'select'), o?.count ? (counting = { head: Boolean(o.head) }) : null, b
      ),
      order: (col: string, o: { ascending?: boolean; nullsFirst?: boolean } = {}) => (
        orders.push({ col, asc: o.ascending !== false, nullsFirst: Boolean(o.nullsFirst) }), b
      ),
      limit: (n: number) => ((limit = n), b),
      eq: (k: string, v: unknown) => (filters.push((r) => r[k] === v), b),
      neq: (k: string, v: unknown) => (filters.push((r) => r[k] !== v), b),
      in: (k: string, vs: unknown[]) => (filters.push((r) => vs.includes(r[k])), b),
      gte: (k: string, v: unknown) => (filters.push((r) => r[k] != null && cmp(r[k], v) >= 0), b),
      lte: (k: string, v: unknown) => (filters.push((r) => r[k] != null && cmp(r[k], v) <= 0), b),
      lt: (k: string, v: unknown) => (filters.push((r) => r[k] != null && cmp(r[k], v) < 0), b),
      ilike: (k: string, pattern: string) => (filters.push((r) => r[k] != null && likeToRegex(pattern).test(String(r[k]))), b),
      is: (k: string, v: unknown) => (filters.push((r) => (v === null ? val(r, k) == null : val(r, k) === v)), b),
      not: (k: string, o: string, v: unknown) => (filters.push((r) => (o === 'is' && v === null ? val(r, k) != null : val(r, k) !== v)), b),
      or: (expr: string) => ((usedOr = true), filters.push(parseOr(expr)), b),
      update: (p: Row, o?: { count?: string }) => ((op = 'update'), (patch = p), o?.count ? (counting = { head: false }) : null, b),
      delete: (o?: { count?: string }) => ((op = 'delete'), o?.count ? (counting = { head: false }) : null, b),
      insert: (r: Row | Row[]) => ((op = 'insert'), (inserted = Array.isArray(r) ? r : [r]), b),
      upsert: (r: Row | Row[], o: { onConflict: string; ignoreDuplicates?: boolean }) => (
        (op = 'upsert'),
        (inserted = Array.isArray(r) ? r : [r]),
        (onConflict = o.onConflict.split(',')),
        (ignoreDuplicates = Boolean(o.ignoreDuplicates)),
        b
      ),
      maybeSingle: async () => {
        const { data, error } = run()
        return { data: Array.isArray(data) ? (data[0] ?? null) : data, error }
      },
      single: async () => {
        const { data, error } = run()
        return { data: Array.isArray(data) ? data[0] : data, error }
      },
      then: (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) => {
        try {
          return Promise.resolve(resolve(run()))
        } catch (e) {
          return reject(e)
        }
      },
    }
    return b
  }

  const db = {
    from: (t: string) => builder(t),
    rpc: async (fn: string, args?: Record<string, unknown>) => {
      rpcCalls.push({ fn, args })
      return rpc[fn] ? { data: rpc[fn](args), error: null } : { data: null, error: { message: `no rpc ${fn}` } }
    },
  } as unknown as DbClient
  return { db, tables, rpcCalls }
}
