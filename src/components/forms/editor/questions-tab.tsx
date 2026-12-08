'use client'

import { useMemo, useState, type ReactNode } from 'react'
import { useTranslations } from 'next-intl'
import {
  closestCenter,
  DndContext,
  KeyboardSensor,
  PointerSensor,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core'
import { SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { ArrowDown, ArrowUp, Eye, EyeOff, GitBranch, GripVertical, Monitor, Plus, Smartphone, Trash2 } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { SegmentedControl } from '@/components/ui/segmented-control'
import { Textarea } from '@/components/ui/textarea'
import { FormRenderer } from '@/components/forms/public/form-renderer'
import { cn } from '@/lib/utils'
import {
  addField,
  addSection,
  duplicateField,
  moveField,
  moveSection,
  removeField,
  removeSection,
  sectionOf,
  updateField,
  updateSection,
} from '@/lib/forms/builder-ops'
import { answerFields, type FieldType, type FormField, type FormSchema } from '@/lib/forms/schema'
import { newField } from '@/lib/forms/templates'
import { DEFAULT_COUNTRY_CODE } from '@/lib/leads/country'
import type { EditorOptions } from './form-editor'
import { FieldEditor } from './field-editor'
import { FIELD_ICONS, PALETTE } from './field-meta'
import type { Draft } from './use-form-draft'

type Update = (patch: Partial<Draft> | ((d: Draft) => Partial<Draft>)) => void

const SECTION_DROP = 'section:'

function AddFieldMenu({ onAdd, children }: { onAdd: (type: FieldType) => void; children: ReactNode }) {
  const t = useTranslations('Forms')
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button variant="outline" size="sm" />}>{children}</DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="max-h-96 w-56 overflow-y-auto">
        {PALETTE.map((g) => (
          <DropdownMenuGroup key={g.group}>
            <DropdownMenuLabel>{t(`editor.palette.${g.group}`)}</DropdownMenuLabel>
            {g.types.map((type) => {
              const Icon = FIELD_ICONS[type]
              return (
                <DropdownMenuItem key={type} onClick={() => onAdd(type)}>
                  <Icon aria-hidden /> {t(`fieldTypes.${type}`)}
                </DropdownMenuItem>
              )
            })}
          </DropdownMenuGroup>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function SortableField({
  field,
  selected,
  onSelect,
  readOnly,
  children,
}: {
  field: FormField
  selected: boolean
  onSelect: () => void
  readOnly: boolean
  children: ReactNode
}) {
  const t = useTranslations('Forms')
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({
    id: field.id,
    disabled: readOnly,
  })
  const Icon = FIELD_ICONS[field.type]
  const mapped = field.maps_to ? (typeof field.maps_to === 'string' ? t(`editor.field.targets.${field.maps_to}`) : t('editor.customField')) : null
  return (
    <div
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={cn(
        'rounded-xl border bg-card transition-shadow',
        selected ? 'border-primary shadow-sm ring-1 ring-primary/30' : 'border-border hover:border-foreground/20',
        isDragging && 'z-10 opacity-80 shadow-lg',
      )}
    >
      <div className="flex items-start gap-1 p-3">
        {!readOnly ? (
          <button
            type="button"
            ref={setActivatorNodeRef}
            {...attributes}
            {...listeners}
            className="mt-0.5 cursor-grab touch-none rounded p-1 text-muted-foreground hover:bg-muted active:cursor-grabbing"
            aria-label={t('editor.dragHandle', { label: field.label || t(`fieldTypes.${field.type}`) })}
          >
            <GripVertical className="size-4" aria-hidden />
          </button>
        ) : null}
        <button type="button" onClick={onSelect} className="flex min-w-0 flex-1 items-start gap-2.5 rounded text-start" aria-expanded={selected}>
          <Icon className="mt-1 size-4 shrink-0 text-muted-foreground" aria-hidden />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm font-medium text-foreground">
              {field.type === 'description' ? field.help || t('fieldTypes.description') : field.label || t('editor.untitled')}
              {field.required ? <span className="ms-0.5 text-destructive">*</span> : null}
            </span>
            <span className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
              <span>{t(`fieldTypes.${field.type}`)}</span>
              {mapped ? <span>→ {mapped}</span> : null}
              {field.logic?.length ? (
                <span className="inline-flex items-center gap-0.5">
                  <GitBranch className="size-3" aria-hidden /> {field.logic.length}
                </span>
              ) : null}
            </span>
          </span>
        </button>
      </div>
      {selected ? <div className="border-t border-border p-4">{children}</div> : null}
    </div>
  )
}

function SectionDrop({ id, empty, children }: { id: string; empty: boolean; children: ReactNode }) {
  const { setNodeRef, isOver } = useDroppable({ id: `${SECTION_DROP}${id}` })
  return (
    <div ref={setNodeRef} className={cn('space-y-2', empty && 'min-h-16 rounded-xl border border-dashed border-border', isOver && empty && 'border-primary bg-primary/5')}>
      {children}
    </div>
  )
}

/** The Questions tab: palette · the form · live preview. */
export function QuestionsTab({
  draft,
  update,
  published,
  readOnly,
  options,
}: {
  draft: Draft
  update: Update
  published: FormSchema | null
  readOnly: boolean
  options: EditorOptions
}) {
  const t = useTranslations('Forms')
  const tTpl = useTranslations('Forms.templates')
  const [selected, setSelected] = useState<string | null>(null)
  const [preview, setPreview] = useState(true)
  const [device, setDevice] = useState<'desktop' | 'mobile'>('desktop')
  const [confirmDelete, setConfirmDelete] = useState<FormField | null>(null)
  const [confirmSection, setConfirmSection] = useState<string | null>(null)
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  )
  const schema = draft.schema
  const publishedIds = useMemo(() => new Set(published ? answerFields(published).map((f) => f.id) : []), [published])

  const setSchema = (fn: (s: FormSchema) => FormSchema) => update((d) => ({ schema: fn(d.schema) }))

  const add = (type: FieldType, sectionId?: string) => {
    const field = newField(type, (k) => tTpl(k))
    const after = !sectionId && selected && sectionOf(schema, selected) ? selected : undefined
    setSchema((s) => addField(s, field, after ? { afterFieldId: after } : { sectionId }))
    setSelected(field.id)
  }

  const remove = (field: FormField) => {
    setSchema((s) => removeField(s, field.id))
    if (selected === field.id) setSelected(null)
    setConfirmDelete(null)
  }

  const askRemove = (field: FormField) => {
    if (publishedIds.has(field.id)) setConfirmDelete(field)
    else remove(field)
  }

  const onDragEnd = ({ active, over }: DragEndEvent) => {
    if (!over || active.id === over.id) return
    const activeId = String(active.id)
    const overId = String(over.id)
    if (overId.startsWith(SECTION_DROP)) {
      const sid = overId.slice(SECTION_DROP.length)
      const target = schema.sections.find((s) => s.id === sid)
      if (target) setSchema((s) => moveField(s, activeId, sid, target.fields.length))
      return
    }
    const to = sectionOf(schema, overId)
    if (!to) return
    setSchema((s) => moveField(s, activeId, to.id, to.fields.findIndex((f) => f.id === overId)))
  }

  const sectionHasPublished = (sid: string) => schema.sections.find((s) => s.id === sid)?.fields.some((f) => publishedIds.has(f.id))

  return (
    <div className={cn('grid gap-4', preview ? 'xl:grid-cols-[176px_minmax(0,1fr)_minmax(0,420px)]' : 'xl:grid-cols-[176px_minmax(0,1fr)]', 'lg:grid-cols-[176px_minmax(0,1fr)]')}>
      {/* Palette (desktop) */}
      <aside className="hidden lg:block" aria-label={t('editor.paletteTitle')}>
        <div className="sticky top-4 space-y-4">
          {PALETTE.map((g) => (
            <div key={g.group} className="space-y-1">
              <p className="px-2 text-xs font-medium text-muted-foreground">{t(`editor.palette.${g.group}`)}</p>
              {g.types.map((type) => {
                const Icon = FIELD_ICONS[type]
                return (
                  <button
                    key={type}
                    type="button"
                    disabled={readOnly}
                    onClick={() => add(type)}
                    className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-sm text-foreground hover:bg-muted disabled:pointer-events-none disabled:opacity-50"
                  >
                    <Icon className="size-4 text-muted-foreground" aria-hidden />
                    {t(`fieldTypes.${type}`)}
                  </button>
                )
              })}
            </div>
          ))}
        </div>
      </aside>

      {/* The form */}
      <div className="min-w-0 space-y-4">
        <div className="flex items-center justify-end">
          <Button variant="ghost" size="sm" onClick={() => setPreview((p) => !p)} className="hidden xl:inline-flex">
            {preview ? <EyeOff aria-hidden /> : <Eye aria-hidden />} {preview ? t('editor.hidePreview') : t('editor.showPreview')}
          </Button>
        </div>
        <Card className="space-y-3 p-4">
          <Input
            value={draft.title}
            maxLength={200}
            aria-label={t('editor.formTitle')}
            placeholder={t('editor.formTitle')}
            disabled={readOnly}
            className="h-11 text-lg font-semibold"
            onChange={(e) => update({ title: e.target.value.slice(0, 200) })}
          />
          <Textarea
            value={draft.description ?? ''}
            maxLength={5000}
            rows={2}
            aria-label={t('editor.formDescription')}
            placeholder={t('editor.formDescription')}
            disabled={readOnly}
            onChange={(e) => update({ description: e.target.value || null })}
          />
        </Card>

        <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
          {schema.sections.map((section, si) => (
            <section key={section.id} className="space-y-2" aria-label={t('editor.sectionN', { n: si + 1, total: schema.sections.length })}>
              {schema.sections.length > 1 || section.title || section.description ? (
                <Card className="space-y-2 border-s-4 border-s-primary p-4">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-medium text-muted-foreground">
                      {t('editor.sectionN', { n: si + 1, total: schema.sections.length })}
                    </span>
                    {!readOnly ? (
                      <div className="flex items-center">
                        <Button variant="ghost" size="icon-sm" aria-label={t('editor.sectionUp')} disabled={si === 0} onClick={() => setSchema((s) => moveSection(s, section.id, -1))}>
                          <ArrowUp aria-hidden />
                        </Button>
                        <Button variant="ghost" size="icon-sm" aria-label={t('editor.sectionDown')} disabled={si === schema.sections.length - 1} onClick={() => setSchema((s) => moveSection(s, section.id, 1))}>
                          <ArrowDown aria-hidden />
                        </Button>
                        {schema.sections.length > 1 ? (
                          <Button variant="ghost" size="icon-sm" aria-label={t('editor.sectionDelete')} onClick={() => setConfirmSection(section.id)}>
                            <Trash2 aria-hidden />
                          </Button>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                  <Input
                    value={section.title ?? ''}
                    maxLength={200}
                    placeholder={t('editor.sectionTitle')}
                    aria-label={t('editor.sectionTitle')}
                    disabled={readOnly}
                    onChange={(e) => setSchema((s) => updateSection(s, section.id, { title: e.target.value }))}
                  />
                  <Textarea
                    value={section.description ?? ''}
                    maxLength={5000}
                    rows={1}
                    placeholder={t('editor.sectionDescription')}
                    aria-label={t('editor.sectionDescription')}
                    disabled={readOnly}
                    onChange={(e) => setSchema((s) => updateSection(s, section.id, { description: e.target.value || undefined }))}
                  />
                </Card>
              ) : null}

              <SortableContext items={section.fields.map((f) => f.id)} strategy={verticalListSortingStrategy}>
                <SectionDrop id={section.id} empty={section.fields.length === 0}>
                  {section.fields.length === 0 ? (
                    <p className="p-4 text-center text-sm text-muted-foreground">{t('editor.emptySection')}</p>
                  ) : null}
                  {section.fields.map((field) => (
                    <SortableField
                      key={field.id}
                      field={field}
                      selected={selected === field.id}
                      readOnly={readOnly}
                      onSelect={() => setSelected((cur) => (cur === field.id ? null : field.id))}
                    >
                      <FieldEditor
                        field={field}
                        schema={schema}
                        customFields={options.customFields}
                        sectionCount={schema.sections.length}
                        sectionIndex={si}
                        readOnly={readOnly}
                        onChange={(patch) => setSchema((s) => updateField(s, field.id, patch))}
                        onDuplicate={() => {
                          const r = duplicateField(schema, field.id)
                          update({ schema: r.schema })
                          if (r.newFieldId) setSelected(r.newFieldId)
                        }}
                        onDelete={() => askRemove(field)}
                        onMoveToSection={(i) => {
                          const target = schema.sections[i]
                          if (target) setSchema((s) => moveField(s, field.id, target.id, target.fields.length))
                        }}
                      />
                    </SortableField>
                  ))}
                </SectionDrop>
              </SortableContext>

              {!readOnly ? (
                <div className="flex flex-wrap items-center gap-2">
                  <AddFieldMenu onAdd={(type) => add(type, section.id)}>
                    <Plus aria-hidden /> {t('editor.addQuestion')}
                  </AddFieldMenu>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => update({ schema: addSection(schema, section.id).schema })}
                  >
                    <Plus aria-hidden /> {t('editor.addSection')}
                  </Button>
                </div>
              ) : null}
            </section>
          ))}
        </DndContext>
      </div>

      {/* Live preview: the same component the public page renders. */}
      {preview ? (
        <aside className="hidden min-w-0 xl:block" aria-label={t('editor.preview')}>
          <div className="sticky top-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-sm font-medium">{t('editor.preview')}</span>
              <SegmentedControl
                size="sm"
                value={device}
                onValueChange={setDevice}
                aria-label={t('editor.device')}
                options={[
                  { value: 'desktop', label: <Monitor className="size-4" aria-label={t('editor.desktop')} /> },
                  { value: 'mobile', label: <Smartphone className="size-4" aria-label={t('editor.mobile')} /> },
                ]}
              />
            </div>
            <div className={cn('max-h-[calc(100vh-8rem)] overflow-y-auto rounded-2xl bg-muted/50 p-3', device === 'mobile' && 'mx-auto w-[375px] max-w-full rounded-[2rem] border-8 border-foreground/80 p-2')}>
              <FormRenderer
                schema={schema}
                title={draft.title}
                description={draft.description}
                theme={draft.theme}
                settings={draft.settings}
                defaultCountry={DEFAULT_COUNTRY_CODE}
                onSubmit={null}
                previewConfirmation={{
                  message: draft.settings.confirmation.message,
                  whatsappLabel: draft.settings.whatsapp_cta.enabled ? draft.settings.whatsapp_cta.button_label || null : null,
                }}
              />
            </div>
          </div>
        </aside>
      ) : null}

      <Dialog open={confirmDelete !== null} onOpenChange={(o) => !o && setConfirmDelete(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('editor.deletePublishedTitle')}</DialogTitle>
            <DialogDescription>{t('editor.deletePublishedBody')}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirmDelete(null)}>
              {t('cancel')}
            </Button>
            <Button variant="destructive" onClick={() => confirmDelete && remove(confirmDelete)}>
              <Trash2 aria-hidden /> {t('editor.deleteQuestion')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={confirmSection !== null} onOpenChange={(o) => !o && setConfirmSection(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('editor.deleteSectionTitle')}</DialogTitle>
            <DialogDescription>
              {confirmSection && sectionHasPublished(confirmSection) ? t('editor.deleteSectionPublished') : t('editor.deleteSectionBody')}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => setConfirmSection(null)}>
              {t('cancel')}
            </Button>
            <Button
              variant="outline"
              onClick={() => {
                if (confirmSection) setSchema((s) => removeSection(s, confirmSection, true))
                setConfirmSection(null)
              }}
            >
              {t('editor.deleteSectionKeep')}
            </Button>
            <Button
              variant="destructive"
              onClick={() => {
                if (confirmSection) setSchema((s) => removeSection(s, confirmSection, false))
                setConfirmSection(null)
              }}
            >
              <Trash2 aria-hidden /> {t('editor.deleteSectionAll')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
