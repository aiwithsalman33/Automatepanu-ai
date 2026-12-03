/**
 * Test-only: a small in-memory stand-in for the PostgREST client, with
 * enough of the query builder for the Meta service code (eq, neq, in,
 * gte, lte, or, order, limit, select-after-write, upsert, maybeSingle,
 * single) and the one unique index that matters (a Page can be selected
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

/** PostgREST `or` syntax, the subset we use: `col.is.null`, `col.lt.v`, `col.eq.v`. */
function parseOr(expr: string): Filter {
  const parts = expr.split(/,(?=[a-z_]+\.(?:is|lt|gt|eq|lte|gte)\.)/)
  const tests = parts.map((p) => {
    const [col, op, ...rest] = p.split('.')
    const v = rest.join('.')
    return (r: Row) => {
      const x = r[col]
      if (op === 'is') return v === 'null' ? x == null : String(x) === v
      if (x == null) return false
      if (op === 'eq') return String(x) === v
      if (op === 'lt') return cmp(x, v) < 0
      if (op === 'lte') return cmp(x, v) <= 0
      if (op === 'gt') return cmp(x, v) > 0
      if (op === 'gte') return cmp(x, v) >= 0
      return false
    }
  })
  return (r) => tests.some((t) => t(r))
}

export interface FakeDb {
  db: DbClient
  tables: Tables
  /** Calls to db.rpc(name, args). */
  rpcCalls: { fn: string; args: Record<string, unknown> | undefined }[]
}

export function makeFakeDb(tables: Tables = {}, rpc: Record<string, (args: Record<string, unknown> | undefined) => unknown> = {}): FakeDb {
  let seq = 0
  const rpcCalls: FakeDb['rpcCalls'] = []

  function builder(table: string) {
    const filters: Filter[] = []
    let op: 'select' | 'update' | 'delete' | 'insert' | 'upsert' = 'select'
    let patch: Row = {}
    let inserted: Row[] = []
    let onConflict: string[] = []
    let order: { col: string; asc: boolean; nullsFirst: boolean } | null = null
    let limit: number | null = null
    let returning = false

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
        if (order) {
          const { col, asc, nullsFirst } = order
          out = [...out].sort((a, b) => {
            if (a[col] == null && b[col] == null) return 0
            if (a[col] == null) return nullsFirst ? -1 : 1
            if (b[col] == null) return nullsFirst ? 1 : -1
            return cmp(a[col], b[col]) * (asc ? 1 : -1)
          })
        }
        if (limit !== null) out = out.slice(0, limit)
        return { data: out, error: null }
      }
      if (op === 'delete') {
        tables[table] = rows().filter((r) => !filters.every((f) => f(r)))
        return { data: null, error: null }
      }
      if (op === 'update') {
        const targets = matching()
        const before = targets.map((r) => ({ ...r }))
        targets.forEach((r) => Object.assign(r, patch))
        const err = uniqueViolation()
        if (err) {
          targets.forEach((r, i) => Object.assign(r, before[i]))
          return { data: null, error: err }
        }
        return { data: returning ? targets : null, error: null }
      }
      if (op === 'insert') {
        const made = inserted.map((r) => ({ id: `id-${++seq}`, is_selected: false, ...r }))
        rows().push(...made)
        return { data: made, error: null }
      }
      for (const r of inserted) {
        const hit = rows().find((x) => onConflict.every((k) => x[k] === r[k]))
        if (hit) Object.assign(hit, r)
        else rows().push({ id: `id-${++seq}`, is_selected: false, leadgen_subscribed_at: null, last_error: null, ...r })
      }
      return { data: null, error: null }
    }

    const b: Record<string, unknown> = {
      select: () => ((returning = op !== 'select'), b),
      order: (col: string, o: { ascending?: boolean; nullsFirst?: boolean } = {}) => (
        (order = { col, asc: o.ascending !== false, nullsFirst: Boolean(o.nullsFirst) }), b
      ),
      limit: (n: number) => ((limit = n), b),
      eq: (k: string, v: unknown) => (filters.push((r) => r[k] === v), b),
      neq: (k: string, v: unknown) => (filters.push((r) => r[k] !== v), b),
      in: (k: string, vs: unknown[]) => (filters.push((r) => vs.includes(r[k])), b),
      gte: (k: string, v: unknown) => (filters.push((r) => r[k] != null && cmp(r[k], v) >= 0), b),
      lte: (k: string, v: unknown) => (filters.push((r) => r[k] != null && cmp(r[k], v) <= 0), b),
      or: (expr: string) => (filters.push(parseOr(expr)), b),
      update: (p: Row) => ((op = 'update'), (patch = p), b),
      delete: () => ((op = 'delete'), b),
      insert: (r: Row | Row[]) => ((op = 'insert'), (inserted = Array.isArray(r) ? r : [r]), b),
      upsert: (r: Row[], o: { onConflict: string }) => (
        (op = 'upsert'), (inserted = r), (onConflict = o.onConflict.split(',')), b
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
