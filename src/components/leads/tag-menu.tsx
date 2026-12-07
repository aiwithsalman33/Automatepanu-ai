'use client'

import { useState } from 'react'
import { useTranslations } from 'next-intl'
import { Plus, Search, Tag } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { cn } from '@/lib/utils'
import { findTagByName, type PickerTag } from './tag-picker'

/**
 * "Add tag" button with a small menu: search the workspace's tags and pick
 * one, or type a new name and create it (admins and owners only, the same
 * rule as everywhere else). Used by the bulk bar and the lead drawer.
 */
export function TagMenu({
  tags,
  exclude = [],
  canCreate,
  disabled,
  label,
  size = 'sm',
  align = 'start',
  onPick,
  onCreate,
}: {
  tags: PickerTag[]
  /** Tags already on the lead, left out of the list. */
  exclude?: string[]
  canCreate: boolean
  disabled?: boolean
  label: string
  size?: 'sm' | 'xs'
  /** Which edge of the button the menu lines up with. */
  align?: 'start' | 'end'
  onPick: (tagId: string) => void
  onCreate: (name: string) => void
}) {
  const t = useTranslations('Leads')
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')

  const term = query.trim().replace(/\s+/g, ' ')
  const exact = term ? findTagByName(tags, term) : undefined
  const options = tags
    .filter((tag) => !exclude.includes(tag.id))
    .filter((tag) => !term || tag.name.toLowerCase().includes(term.toLowerCase()))
    .slice(0, 50)
  const canOfferCreate = canCreate && term.length > 0 && term.length <= 50 && !exact

  const close = () => {
    setOpen(false)
    setQuery('')
  }
  const pick = (tagId: string) => {
    close()
    onPick(tagId)
  }
  const create = () => {
    if (exact) return pick(exact.id)
    if (!canOfferCreate) return
    close()
    onCreate(term)
  }

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (!next) setQuery('')
      }}
    >
      <PopoverTrigger render={<Button variant="outline" size={size} disabled={disabled} />}>
        <Tag aria-hidden /> {label}
      </PopoverTrigger>
      <PopoverContent align={align} className="w-64 gap-2 p-2">
        <div className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <Input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== 'Enter') return
              e.preventDefault()
              if (exact && !exclude.includes(exact.id)) pick(exact.id)
              else if (canOfferCreate) create()
              else if (options.length === 1) pick(options[0].id)
            }}
            placeholder={canCreate ? t('add.tagsPlaceholderCreate') : t('bulk.tagSearch')}
            aria-label={t('bulk.tagSearch')}
            maxLength={50}
            className="h-8 pl-8"
          />
        </div>
        <ul className="max-h-56 overflow-y-auto" role="listbox" aria-label={label}>
          {options.map((tag) => (
            <li key={tag.id}>
              <button
                type="button"
                role="option"
                aria-selected={false}
                onClick={() => pick(tag.id)}
                className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-muted focus-visible:bg-muted focus-visible:outline-none"
              >
                <span className="size-2 shrink-0 rounded-full" style={{ background: tag.color ?? 'var(--muted-foreground)' }} aria-hidden />
                <span className="truncate">{tag.name}</span>
              </button>
            </li>
          ))}
        </ul>
        {canOfferCreate ? (
          <button
            type="button"
            onClick={create}
            className={cn(
              'flex w-full items-center gap-1.5 rounded-md border border-dashed border-primary/50 px-2 py-1.5 text-left text-sm font-medium text-primary',
              'hover:bg-primary/5',
            )}
          >
            <Plus className="size-3.5 shrink-0" aria-hidden />
            <span className="truncate">{t('add.createTag', { name: term })}</span>
          </button>
        ) : null}
        {options.length === 0 && !canOfferCreate ? (
          <p className="px-2 py-1 text-xs text-muted-foreground">
            {term ? (canCreate ? t('add.noTagMatch') : t('add.noTagMatchAgent')) : t('drawer.noTags')}
          </p>
        ) : null}
        {!canCreate ? <p className="px-2 text-xs text-muted-foreground">{t('add.tagsHintAgent')}</p> : null}
      </PopoverContent>
    </Popover>
  )
}
