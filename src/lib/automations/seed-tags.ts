/**
 * Starter recipes can name a tag instead of pointing at one
 * (`add_tag` with `tag_name`, e.g. the Meta leads recipe's
 * "lead-no-reply"), because tag ids belong to each workspace. Before the
 * builder opens, the new-automation page finds that tag by name, creates
 * it if it doesn't exist, and puts its id in `tag_id`.
 */

export interface SeedStep {
  step_type: string
  step_config: Record<string, unknown>
  branches?: { yes: SeedStep[]; no: SeedStep[] }
}

export interface TagApi {
  list(): Promise<{ id: string; name: string }[]>
  create(name: string): Promise<{ id: string } | null>
}

function namedTags(steps: SeedStep[], out = new Set<string>()): Set<string> {
  for (const s of steps) {
    const name = s.step_config.tag_name
    if (s.step_type === 'add_tag' && !s.step_config.tag_id && typeof name === 'string' && name.trim()) out.add(name.trim())
    if (s.branches) {
      namedTags(s.branches.yes, out)
      namedTags(s.branches.no, out)
    }
  }
  return out
}

function fill<T extends SeedStep>(steps: T[], ids: Map<string, string>): T[] {
  return steps.map((s) => {
    const name = typeof s.step_config.tag_name === 'string' ? s.step_config.tag_name.trim() : ''
    let step_config = s.step_config
    if (name) {
      // tag_name is a seed-only hint; it never reaches the saved step.
      const { tag_name: _drop, ...rest } = s.step_config
      void _drop
      step_config = { ...rest, tag_id: (s.step_config.tag_id as string) || ids.get(name) || '' }
    }
    return {
      ...s,
      step_config,
      ...(s.branches ? { branches: { yes: fill(s.branches.yes, ids), no: fill(s.branches.no, ids) } } : {}),
    }
  })
}

/** Resolve every named seed tag; a tag that can't be found or made is left for the person to pick. */
export async function resolveSeedTags<T extends SeedStep>(steps: T[], api: TagApi): Promise<T[]> {
  const wanted = namedTags(steps)
  if (wanted.size === 0) return steps
  const ids = new Map<string, string>()
  try {
    const existing = await api.list()
    for (const name of wanted) {
      const hit = existing.find((t) => t.name.trim().toLowerCase() === name.toLowerCase())
      const id = hit?.id ?? (await api.create(name))?.id
      if (id) ids.set(name, id)
    }
  } catch {
    // Offline / no permission: the builder shows the tag picker empty.
  }
  return fill(steps, ids)
}

/** The browser implementation over /api/tags. */
export const browserTagApi: TagApi = {
  async list() {
    const res = await fetch('/api/tags', { cache: 'no-store' })
    if (!res.ok) return []
    return ((await res.json()) as { tags?: { id: string; name: string }[] }).tags ?? []
  },
  async create(name) {
    const res = await fetch('/api/tags', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name, color: '#f59e0b' }),
    })
    if (!res.ok) return null
    return ((await res.json()) as { tag?: { id: string } }).tag ?? null
  },
}
