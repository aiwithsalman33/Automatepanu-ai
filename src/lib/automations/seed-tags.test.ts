import { describe, expect, it, vi } from 'vitest'
import { resolveSeedTags, type SeedStep, type TagApi } from './seed-tags'

const recipe = (): SeedStep[] => [
  { step_type: 'send_template', step_config: { template_name: '' } },
  {
    step_type: 'condition',
    step_config: { subject: 'lead_replied' },
    branches: { yes: [], no: [{ step_type: 'add_tag', step_config: { tag_id: '', tag_name: 'lead-no-reply' } }] },
  },
]

function api(existing: { id: string; name: string }[] = []): TagApi & { create: ReturnType<typeof vi.fn> } {
  return {
    list: vi.fn().mockResolvedValue(existing),
    create: vi.fn().mockResolvedValue({ id: 'new-tag' }),
  }
}

const noBranchTag = (steps: SeedStep[]) => steps[1].branches!.no[0].step_config

describe('resolveSeedTags', () => {
  it('uses an existing tag with the same name, ignoring case', async () => {
    const tags = api([{ id: 'tag-7', name: 'Lead-No-Reply ' }])
    const out = await resolveSeedTags(recipe(), tags)
    expect(noBranchTag(out)).toEqual({ tag_id: 'tag-7' })
    expect(tags.create).not.toHaveBeenCalled()
  })

  it('creates the tag when it doesn’t exist', async () => {
    const tags = api()
    const out = await resolveSeedTags(recipe(), tags)
    expect(tags.create).toHaveBeenCalledWith('lead-no-reply')
    expect(noBranchTag(out)).toEqual({ tag_id: 'new-tag' })
  })

  it('leaves the picker empty when the API fails, and drops the hint', async () => {
    const tags: TagApi = { list: vi.fn().mockRejectedValue(new Error('offline')), create: vi.fn() }
    const out = await resolveSeedTags(recipe(), tags)
    expect(noBranchTag(out)).toEqual({ tag_id: '' })
  })

  it('does nothing for recipes without named tags', async () => {
    const steps: SeedStep[] = [{ step_type: 'add_tag', step_config: { tag_id: '' } }]
    const tags = api()
    expect(await resolveSeedTags(steps, tags)).toBe(steps)
    expect(tags.list).not.toHaveBeenCalled()
  })
})
