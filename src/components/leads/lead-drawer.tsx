'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { useFormatter, useTranslations } from 'next-intl'
import { Briefcase, MessageSquare, Trash2, User, X } from 'lucide-react'
import { toast } from 'sonner'

import { DealForm } from '@/components/pipelines/deal-form'
import { Button, buttonVariants } from '@/components/ui/button'
import { ErrorState } from '@/components/ui/error-state'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Separator } from '@/components/ui/separator'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Skeleton } from '@/components/ui/skeleton'
import type { LeadRow, LeadStatus } from '@/lib/meta/leads-query'
import type { Contact, PipelineStage } from '@/types'
import { tagChipStyle } from '@/lib/inbox/display'
import { cn } from '@/lib/utils'
import { LeadStatusBadge, LeadStatusSelect } from './lead-status'
import { TagMenu } from './tag-menu'
import type { PickerTag } from './tag-picker'

interface LeadDetail {
  lead: LeadRow
  form: { form_id: string; name: string | null } | null
  /** Website-form leads: the form and the response that made the lead. */
  websiteForm?: { id: string; title: string | null; responseId: string | null } | null
  contact: { id: string; name: string | null; phone: string; email: string | null; company: string | null } | null
  /** The contact's tags (tags belong to contacts). */
  tags: PickerTag[]
  conversationId: string | null
  event: { status: string; attempts: number; last_error: string | null; received_at: string; source: string } | null
  autoMessage: { id: string; status: string; sentAt: string } | null
  pipeline: { id: string; name: string; stages: PipelineStage[] } | null
  canEdit: boolean
}

interface Step {
  key: string
  label: string
  at?: string | null
  detail?: string | null
  tone?: 'bad' | 'warn'
}

/** Lead received → template sent → delivered → read → replied, as far as it got. */
function timeline(t: ReturnType<typeof useTranslations<'Leads'>>, d: LeadDetail): Step[] {
  const l = d.lead
  const steps: Step[] = [{ key: 'received', label: t('drawer.tlReceived'), at: l.created_time }]
  const sentAt = d.autoMessage?.sentAt ?? l.auto_message_at
  switch (l.auto_message_status) {
    case 'pending':
      steps.push({ key: 'pending', label: t('drawer.tlPending'), at: l.auto_message_at })
      break
    case 'failed':
      steps.push({ key: 'failed', label: t('drawer.tlFailed'), at: l.auto_message_at, detail: l.auto_message_error, tone: 'bad' })
      break
    case 'skipped':
      steps.push({ key: 'skipped', label: t('drawer.tlSkipped'), at: l.auto_message_at, detail: l.auto_message_error, tone: 'warn' })
      break
    case 'sent':
    case 'delivered':
    case 'read':
      steps.push({ key: 'sent', label: t('drawer.tlSent'), at: sentAt })
      if (l.auto_message_status !== 'sent') steps.push({ key: 'delivered', label: t('drawer.tlDelivered') })
      if (l.auto_message_status === 'read') steps.push({ key: 'read', label: t('drawer.tlRead') })
      break
  }
  if (l.replied_at) steps.push({ key: 'replied', label: t('drawer.tlReplied'), at: l.replied_at })
  return steps
}

const UNASSIGNED = '__none__'

/**
 * Right-hand drawer with one lead: contact details, every answer, where
 * it came from (form, campaign, ad set, ad), status and assignment.
 */
export function LeadDrawer({
  leadId,
  members,
  tags = [],
  canCreateTags = false,
  onTagCreated,
  onClose,
  onChange,
  canDelete = false,
  onDelete,
}: {
  leadId: string | null
  members: { userId: string; name: string | null }[]
  /** The workspace's tags, for "Add tag". */
  tags?: PickerTag[]
  /** Admin/owner: "Add tag" can create a new tag. */
  canCreateTags?: boolean
  /** A new tag was created: refresh the workspace's tag list. */
  onTagCreated?: () => void
  onClose: () => void
  onChange: (id: string, patch: { status?: LeadStatus; assignedTo?: string | null }) => Promise<boolean>
  /** Owner/admin: show "Delete lead". */
  canDelete?: boolean
  onDelete?: (id: string) => Promise<void>
}) {
  const t = useTranslations('Leads')
  const format = useFormatter()
  const [detail, setDetail] = useState<LeadDetail | null>(null)
  const [failed, setFailed] = useState(false)
  const [dealOpen, setDealOpen] = useState(false)
  const [tagBusy, setTagBusy] = useState(false)

  const load = useCallback(async (id: string) => {
    setFailed(false)
    setDetail(null)
    try {
      const res = await fetch(`/api/leads/${id}`, { cache: 'no-store' })
      if (!res.ok) throw new Error()
      setDetail((await res.json()) as LeadDetail)
    } catch {
      setFailed(true)
    }
  }, [])

  useEffect(() => {
    if (leadId) void load(leadId)
  }, [leadId, load])

  const lead = detail?.lead
  const change = async (patch: { status?: LeadStatus; assignedTo?: string | null }) => {
    if (!lead) return
    if (await onChange(lead.id, patch)) {
      setDetail((d) =>
        d
          ? {
              ...d,
              lead: {
                ...d.lead,
                ...(patch.status ? { status: patch.status } : {}),
                ...(patch.assignedTo !== undefined ? { assigned_to: patch.assignedTo } : {}),
              },
            }
          : d,
      )
    }
  }

  /** Add (POST) or remove (DELETE) a tag on the lead's contact. */
  const changeTags = async (method: 'POST' | 'DELETE', body: Record<string, unknown>, done: string) => {
    if (!lead) return
    setTagBusy(true)
    try {
      const res = await fetch(`/api/leads/${lead.id}/tags`, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      const out = (await res.json().catch(() => ({}))) as { tags?: PickerTag[]; error?: string }
      if (!res.ok || !out.tags) throw new Error(out.error)
      setDetail((d) => (d && d.lead.id === lead.id ? { ...d, tags: out.tags! } : d))
      toast.success(done)
      if (Array.isArray(body.newTags) && body.newTags.length > 0) onTagCreated?.()
    } catch (err) {
      toast.error(err instanceof Error && err.message ? err.message : t('drawer.tagFailed'))
    } finally {
      setTagBusy(false)
    }
  }

  return (
    <Sheet open={Boolean(leadId)} onOpenChange={(open) => !open && onClose()}>
      <SheetContent className="w-full overflow-y-auto sm:max-w-md">
        {failed ? (
          <div className="p-4">
            <SheetTitle className="sr-only">{t('drawer.title')}</SheetTitle>
            <ErrorState onRetry={() => leadId && void load(leadId)} />
          </div>
        ) : !lead ? (
          <div className="space-y-3 p-4">
            <SheetTitle className="sr-only">{t('drawer.title')}</SheetTitle>
            <Skeleton className="h-7 w-2/3" />
            <Skeleton className="h-4 w-1/2" />
            <Skeleton className="h-32 w-full" />
          </div>
        ) : (
          <>
            <SheetHeader className="pr-12">
              <SheetTitle className="text-lg font-semibold">{lead.full_name ?? lead.phone ?? lead.email ?? t('noName')}</SheetTitle>
              <SheetDescription>
                {t('drawer.received', {
                  time: format.dateTime(new Date(lead.created_time), { dateStyle: 'medium', timeStyle: 'short' }),
                })}
              </SheetDescription>
            </SheetHeader>

            <div className="space-y-5 px-4 pb-6">
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <span className="text-xs font-medium text-muted-foreground">{t('table.status')}</span>
                  {detail.canEdit ? (
                    <LeadStatusSelect value={lead.status} label={t('table.status')} onChange={(s) => void change({ status: s })} />
                  ) : (
                    <div>
                      <LeadStatusBadge status={lead.status} />
                    </div>
                  )}
                </div>
                <div className="space-y-1.5">
                  <span className="text-xs font-medium text-muted-foreground">{t('table.assigned')}</span>
                  <Select
                    value={lead.assigned_to ?? UNASSIGNED}
                    onValueChange={(v) => v && void change({ assignedTo: v === UNASSIGNED ? null : v })}
                    disabled={!detail.canEdit}
                  >
                    <SelectTrigger aria-label={t('table.assigned')}>
                      <SelectValue>
                        {lead.assigned_to
                          ? (members.find((m) => m.userId === lead.assigned_to)?.name ?? '—')
                          : t('unassigned')}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={UNASSIGNED}>{t('unassigned')}</SelectItem>
                      {members.map((m) => (
                        <SelectItem key={m.userId} value={m.userId}>
                          {m.name ?? m.userId}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>

              <div className="flex flex-wrap gap-2">
                {detail.conversationId ? (
                  <Link href={`/inbox?c=${detail.conversationId}`} className={buttonVariants({ size: 'sm' })}>
                    <MessageSquare aria-hidden /> {t('drawer.openChat')}
                  </Link>
                ) : null}
                {detail.contact ? (
                  <Link href={`/contacts?q=${encodeURIComponent(detail.contact.phone || detail.contact.name || '')}`} className={buttonVariants({ size: 'sm', variant: 'outline' })}>
                    <User aria-hidden /> {t('drawer.openContact')}
                  </Link>
                ) : null}
                {detail.canEdit && detail.contact ? (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={!detail.pipeline}
                    title={detail.pipeline ? undefined : t('drawer.noPipeline')}
                    onClick={() => setDealOpen(true)}
                  >
                    <Briefcase aria-hidden /> {t('drawer.createDeal')}
                  </Button>
                ) : null}
              </div>
              {detail.canEdit && detail.contact && !detail.pipeline ? (
                <p className="text-xs text-muted-foreground">{t('drawer.noPipeline')}</p>
              ) : null}
              {!detail.contact ? (
                <p className="text-sm text-muted-foreground">{t(detail.lead.phone ? 'drawer.contactUnlinked' : 'drawer.noContact')}</p>
              ) : null}

              {/* Tags live on the lead's contact. */}
              <section className="space-y-2" aria-busy={tagBusy}>
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-sm font-semibold text-foreground">{t('drawer.tags')}</h3>
                  {detail.canEdit && detail.contact && (tags.length > 0 || canCreateTags) ? (
                    <TagMenu
                      tags={tags}
                      exclude={detail.tags.map((tag) => tag.id)}
                      canCreate={canCreateTags}
                      disabled={tagBusy}
                      size="xs"
                      align="end"
                      label={t('drawer.addTag')}
                      onPick={(tagId) => void changeTags('POST', { tagIds: [tagId] }, t('drawer.tagAdded'))}
                      onCreate={(name) => void changeTags('POST', { newTags: [name] }, t('drawer.tagAdded'))}
                    />
                  ) : null}
                </div>
                {!detail.contact ? (
                  <p className="text-xs text-muted-foreground">{t('drawer.tagsNeedContact')}</p>
                ) : detail.tags.length === 0 ? (
                  <p className="text-xs text-muted-foreground">{t('drawer.noTags')}</p>
                ) : (
                  <ul className="flex flex-wrap gap-1.5">
                    {detail.tags.map((tag) => (
                      <li key={tag.id}>
                        <span
                          className={cn(
                            'inline-flex items-center gap-1 rounded-md py-0.5 text-xs font-medium',
                            detail.canEdit ? 'pr-1 pl-2' : 'px-2',
                          )}
                          style={tagChipStyle(tag.color ?? '#64748b')}
                        >
                          {tag.name}
                          {detail.canEdit ? (
                            <button
                              type="button"
                              disabled={tagBusy}
                              onClick={() => void changeTags('DELETE', { tagId: tag.id }, t('drawer.tagRemoved'))}
                              aria-label={t('add.removeTag', { name: tag.name })}
                              className="rounded p-0.5 hover:bg-black/10 disabled:opacity-50"
                            >
                              <X className="size-3" aria-hidden />
                            </button>
                          ) : null}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </section>

              <Section title={t('drawer.details')}>
                <Field label={t('drawer.phone')} value={lead.phone ?? lead.phone_raw} />
                {lead.phone_raw && !lead.phone ? <p className="text-xs text-status-warning">{t('drawer.phoneInvalid')}</p> : null}
                <Field label={t('drawer.email')} value={lead.email} />
                <Field label={t('drawer.city')} value={lead.city} />
                {lead.company ? <Field label={t('drawer.company')} value={lead.company} /> : null}
                {/* Form consent only exists for Meta leads. */}
                {lead.source !== 'manual' ? (
                  <Field
                    label={t('drawer.consent')}
                    value={
                      lead.whatsapp_consent === true
                        ? t('drawer.consentYes')
                        : lead.whatsapp_consent === false
                          ? t('drawer.consentNo')
                          : t('drawer.consentUnknown')
                    }
                  />
                ) : null}
              </Section>

              <section className="space-y-2">
                <h3 className="text-sm font-semibold text-foreground">{t('drawer.timeline')}</h3>
                <ol className="space-y-3 rounded-xl border border-border p-3">
                  {timeline(t, detail).map((step) => (
                    <li key={step.key} className="flex gap-3 text-sm">
                      <span
                        className={cn(
                          'mt-1.5 size-2 shrink-0 rounded-full',
                          step.tone === 'bad' ? 'bg-status-critical' : step.tone === 'warn' ? 'bg-status-warning' : 'bg-primary',
                        )}
                        aria-hidden
                      />
                      <div className="min-w-0">
                        <p className="text-foreground">{step.label}</p>
                        {step.at ? (
                          <p className="text-xs text-muted-foreground">
                            {format.dateTime(new Date(step.at), { dateStyle: 'medium', timeStyle: 'short' })}
                          </p>
                        ) : null}
                        {step.detail ? <p className="text-xs break-words text-muted-foreground">{step.detail}</p> : null}
                      </div>
                    </li>
                  ))}
                </ol>
              </section>

              {(lead.answers ?? []).length > 0 ? (
                <Section title={t('drawer.answers')}>
                  {(lead.answers ?? []).map((a) => (
                    <Field key={a.key} label={a.label} value={a.value} />
                  ))}
                </Section>
              ) : null}

              <Section title={t('drawer.source')}>
                {lead.source === 'manual' ? (
                  <Field label={t('drawer.origin')} value={t('source.manual')} />
                ) : lead.source === 'website_form' ? (
                  <>
                    <Field label={t('drawer.origin')} value={t('source.website_form')} />
                    <Field label={t('table.form')} value={detail.websiteForm?.title ?? null} />
                    {detail.websiteForm?.responseId ? (
                      <div className="grid grid-cols-[8rem_1fr] gap-2 text-sm">
                        <dt className="sr-only">{t('drawer.response')}</dt>
                        <dd className="col-start-2">
                          <Link href={`/forms/responses/${detail.websiteForm.responseId}`} className="font-medium text-primary underline-offset-2 hover:underline">
                            {t('drawer.viewResponse')}
                          </Link>
                        </dd>
                      </div>
                    ) : null}
                  </>
                ) : (
                  <>
                    <Field label={t('table.form')} value={detail.form?.name ?? lead.form_id} />
                    <Field label={t('drawer.campaign')} value={lead.campaign_name ?? (lead.is_organic ? t('organic') : null)} />
                    <Field label={t('drawer.adset')} value={lead.adset_name} />
                    <Field label={t('drawer.ad')} value={lead.ad_name} />
                    <Field label={t('drawer.platform')} value={lead.platform ? t.has(`platform.${lead.platform}`) ? t(`platform.${lead.platform}`) : lead.platform : null} />
                    <Field label={t('drawer.leadId')} value={lead.leadgen_id} mono />
                  </>
                )}
              </Section>

              {detail.event ? (
                <>
                  <Separator />
                  <p className="text-xs text-muted-foreground">
                    {t('drawer.captured', { source: t(`source.${detail.event.source}`), attempts: detail.event.attempts })}
                    {detail.event.last_error ? ` · ${detail.event.last_error}` : ''}
                  </p>
                </>
              ) : null}

              {canDelete && onDelete ? (
                <>
                  <Separator />
                  <div className="flex items-center justify-between gap-3">
                    <p className="text-xs text-muted-foreground">{t('delete.hint')}</p>
                    <Button
                      size="sm"
                      variant="outline"
                      className="shrink-0 text-destructive hover:text-destructive"
                      onClick={() => void onDelete(lead.id)}
                    >
                      <Trash2 aria-hidden /> {t('drawer.delete')}
                    </Button>
                  </div>
                </>
              ) : null}
            </div>
            {detail.pipeline && detail.contact ? (
              <DealForm
                open={dealOpen}
                onOpenChange={setDealOpen}
                pipelineId={detail.pipeline.id}
                stages={detail.pipeline.stages}
                defaultContact={detail.contact as unknown as Contact}
                defaultTitle={t('drawer.dealTitle', { name: lead.full_name ?? lead.phone ?? lead.email ?? t('noName') })}
                onSaved={() => {
                  setDealOpen(false)
                  toast.success(t('drawer.dealCreated'))
                }}
              />
            ) : null}
          </>
        )}
      </SheetContent>
    </Sheet>
  )
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="space-y-2">
      <h3 className="text-sm font-semibold text-foreground">{title}</h3>
      <dl className="space-y-2 rounded-xl border border-border p-3">{children}</dl>
    </section>
  )
}

function Field({ label, value, mono }: { label: string; value: string | null | undefined; mono?: boolean }) {
  return (
    <div className="grid grid-cols-[8rem_1fr] gap-2 text-sm">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className={mono ? 'font-mono text-xs break-all' : 'break-words whitespace-pre-wrap text-foreground'}>{value || '—'}</dd>
    </div>
  )
}
