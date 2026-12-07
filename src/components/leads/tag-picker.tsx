'use client'

import { useId, useMemo, useState } from 'react'
import { useTranslations } from 'next-intl'
import { Plus, Search, X } from 'lucide-react'

import { Input } from '@/components/ui/input'
import { tagChipStyle } from '@/lib/inbox/display'
import { cn } from '@/lib/utils'

export interface PickerTag {
  id: string
  name: string
  color: string | null
}

/** What the picker hands back: existing tags by id, and names of tags to create. */
export interface TagSelection {
  tagIds: string[]
  newTags: string[]
}

export const EMPTY_TAG_SELECTION: TagSelection = { tagIds: [], newTags: [] }

const NEW_TAG_PREVIEW = '#64748b'
const MAX_NEW = 10

/** Find an existing tag by name, ignoring case and extra spaces. */
export function findTagByName(tags: PickerTag[], name: string): PickerTag | undefined {
  const key = name.trim().replace(/\s+/g, ' ').toLowerCase()
  return tags.find((t) => t.name.trim().toLowerCase() === key)
}

/**
 * Pick existing tags, or type a new one and press Enter to create it
 * (admins and owners only, the same rule as everywhere else). New tags are
 * created on save.
 */
export function TagPicker({
  tags,
  value,
  onChange,
  canCreate,
}: {
  tags: PickerTag[]
  value: TagSelection
  onChange: (next: TagSelection) => void
  canCreate: boolean
}) {
  const t = useTranslations('Leads.add')
  const id = useId()
  const [query, setQuery] = useState('')

  const byId = useMemo(() => new Map(tags.map((tag) => [tag.id, tag])), [tags])
  const term = query.trim().replace(/\s+/g, ' ')
  const exact = term ? findTagByName(tags, term) : undefined
  const alreadyNew = value.newTags.some((n) => n.toLowerCase() === term.toLowerCase())
  const matches = tags
    .filter((tag) => !value.tagIds.includes(tag.id))
    .filter((tag) => !term || tag.name.toLowerCase().includes(term.toLowerCase()))
    .slice(0, 8)
  const canOfferCreate = canCreate && term.length > 0 && term.length <= 50 && !exact && !alreadyNew && value.newTags.length < MAX_NEW

  const add = (tagId: string) => {
    if (!value.tagIds.includes(tagId)) onChange({ ...value, tagIds: [...value.tagIds, tagId] })
    setQuery('')
  }
  const create = () => {
    if (exact) return add(exact.id)
    if (!canOfferCreate) return
    onChange({ ...value, newTags: [...value.newTags, term] })
    setQuery('')
  }
  const removeId = (tagId: string) => onChange({ ...value, tagIds: value.tagIds.filter((x) => x !== tagId) })
  const removeNew = (name: string) => onChange({ ...value, newTags: value.newTags.filter((x) => x !== name) })

  const chosen = value.tagIds.length + value.newTags.length

  return (
    <div className="space-y-2">
      {chosen > 0 ? (
        <ul className="flex flex-wrap gap-1.5" aria-label={t('tagsChosen')}>
          {value.tagIds.map((tagId) => {
            const tag = byId.get(tagId)
            if (!tag) return null
            return (
              <li key={tagId}>
                <span
                  className="inline-flex items-center gap-1 rounded-md py-0.5 pr-1 pl-2 text-xs font-medium"
                  style={tagChipStyle(tag.color ?? NEW_TAG_PREVIEW)}
                >
                  {tag.name}
                  <button
                    type="button"
                    onClick={() => removeId(tagId)}
                    aria-label={t('removeTag', { name: tag.name })}
                    className="rounded p-0.5 hover:bg-black/10"
                  >
                    <X className="size-3" aria-hidden />
                  </button>
                </span>
              </li>
            )
          })}
          {value.newTags.map((name) => (
            <li key={`new-${name}`}>
              <span
                className="inline-flex items-center gap-1 rounded-md border border-dashed border-border py-0.5 pr-1 pl-2 text-xs font-medium text-foreground"
                title={t('newTagHint')}
              >
                {name}
                <span className="text-[10px] font-semibold text-muted-foreground uppercase">{t('newTagBadge')}</span>
                <button
                  type="button"
                  onClick={() => removeNew(name)}
                  aria-label={t('removeTag', { name })}
                  className="rounded p-0.5 hover:bg-black/10"
                >
                  <X className="size-3" aria-hidden />
                </button>
              </span>
            </li>
          ))}
        </ul>
      ) : null}

      <div className="relative">
        <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
        <Input
          id={`${id}-tag-search`}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              // Enter picks or creates a tag; it must not submit the lead form.
              e.preventDefault()
              if (exact) add(exact.id)
              else if (canOfferCreate) create()
              else if (matches.length === 1) add(matches[0].id)
            }
          }}
          placeholder={canCreate ? t('tagsPlaceholderCreate') : t('tagsPlaceholder')}
          aria-label={t('tags')}
          aria-describedby={`${id}-tag-hint`}
          maxLength={50}
          className="pl-9"
        />
      </div>

      {term || matches.length > 0 ? (
        <div className="flex flex-wrap gap-1.5">
          {matches.map((tag) => (
            <button
              key={tag.id}
              type="button"
              onClick={() => add(tag.id)}
              className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-xs font-medium transition-opacity hover:opacity-80"
              style={tagChipStyle(tag.color ?? NEW_TAG_PREVIEW)}
            >
              <Plus className="size-3" aria-hidden />
              {tag.name}
            </button>
          ))}
          {canOfferCreate ? (
            <button
              type="button"
              onClick={create}
              className={cn(
                'inline-flex items-center gap-1 rounded-md border border-dashed border-primary/50 px-2 py-0.5 text-xs font-medium text-primary',
                'hover:bg-primary/5',
              )}
            >
              <Plus className="size-3" aria-hidden />
              {t('createTag', { name: term })}
            </button>
          ) : null}
          {term && matches.length === 0 && !canOfferCreate && !exact ? (
            <span className="text-xs text-muted-foreground">{canCreate ? t('noTagMatch') : t('noTagMatchAgent')}</span>
          ) : null}
        </div>
      ) : null}

      <p id={`${id}-tag-hint`} className="text-xs text-muted-foreground">
        {canCreate ? t('tagsHint') : t('tagsHintAgent')}
      </p>
    </div>
  )
}
