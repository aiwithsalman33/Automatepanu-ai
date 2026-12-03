'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { useFormatter, useTranslations } from 'next-intl'
import { MessageSquare, User } from 'lucide-react'

import { buttonVariants } from '@/components/ui/button'
import { ErrorState } from '@/components/ui/error-state'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Separator } from '@/components/ui/separator'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Skeleton } from '@/components/ui/skeleton'
import type { LeadRow, LeadStatus } from '@/lib/meta/leads-query'
import { LeadStatusBadge, LeadStatusSelect } from './lead-status'

interface LeadDetail {
  lead: LeadRow
  form: { form_id: string; name: string | null } | null
  contact: { id: string; name: string | null; phone: string; email: string | null } | null
  conversationId: string | null
  event: { status: string; attempts: number; last_error: string | null; received_at: string; source: string } | null
  canEdit: boolean
}

const UNASSIGNED = '__none__'

/**
 * Right-hand drawer with one lead: contact details, every answer, where
 * it came from (form, campaign, ad set, ad), status and assignment.
 */
export function LeadDrawer({
  leadId,
  members,
  onClose,
  onChange,
}: {
  leadId: string | null
  members: { userId: string; name: string | null }[]
  onClose: () => void
  onChange: (id: string, patch: { status?: LeadStatus; assignedTo?: string | null }) => Promise<boolean>
}) {
  const t = useTranslations('Leads')
  const format = useFormatter()
  const [detail, setDetail] = useState<LeadDetail | null>(null)
  const [failed, setFailed] = useState(false)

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
              </div>
              {!detail.contact ? (
                <p className="text-sm text-muted-foreground">{t(detail.lead.phone ? 'drawer.contactUnlinked' : 'drawer.noContact')}</p>
              ) : null}

              <Section title={t('drawer.details')}>
                <Field label={t('drawer.phone')} value={lead.phone ?? lead.phone_raw} />
                {lead.phone_raw && !lead.phone ? <p className="text-xs text-status-warning">{t('drawer.phoneInvalid')}</p> : null}
                <Field label={t('drawer.email')} value={lead.email} />
                <Field label={t('drawer.city')} value={lead.city} />
              </Section>

              {(lead.answers ?? []).length > 0 ? (
                <Section title={t('drawer.answers')}>
                  {(lead.answers ?? []).map((a) => (
                    <Field key={a.key} label={a.label} value={a.value} />
                  ))}
                </Section>
              ) : null}

              <Section title={t('drawer.source')}>
                <Field label={t('table.form')} value={detail.form?.name ?? lead.form_id} />
                <Field label={t('drawer.campaign')} value={lead.campaign_name ?? (lead.is_organic ? t('organic') : null)} />
                <Field label={t('drawer.adset')} value={lead.adset_name} />
                <Field label={t('drawer.ad')} value={lead.ad_name} />
                <Field label={t('drawer.platform')} value={lead.platform ? t.has(`platform.${lead.platform}`) ? t(`platform.${lead.platform}`) : lead.platform : null} />
                <Field label={t('drawer.leadId')} value={lead.leadgen_id} mono />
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
            </div>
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
