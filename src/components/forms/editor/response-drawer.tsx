'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { useFormatter, useTranslations } from 'next-intl'
import { Download, MessageSquare, ShieldAlert, ShieldCheck, Trash2, User } from 'lucide-react'

import { AutoMessageStatusIcon } from '@/components/leads/auto-message-status'
import { LeadStatusBadge } from '@/components/leads/lead-status'
import { Badge } from '@/components/ui/badge'
import { Button, buttonVariants } from '@/components/ui/button'
import { ErrorState } from '@/components/ui/error-state'
import { Separator } from '@/components/ui/separator'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Skeleton } from '@/components/ui/skeleton'
import { displayValue } from '@/lib/forms/answers'
import type { ResponseRow } from '@/lib/forms/responses-query'
import { answerFields, type FormSchema } from '@/lib/forms/schema'
import type { AutoMessageStatus, LeadStatus } from '@/lib/meta/leads-query'

export interface ResponseDetail extends Omit<ResponseRow, 'schema_snapshot'> {
  schema: FormSchema | null
  files: { id: string; field_id: string; file_name: string; mime: string; size_bytes: number }[]
  lead: {
    id: string
    status: string
    assigned_to: string | null
    assigned_name: string | null
    auto_message_status: string | null
    auto_message_error: string | null
  } | null
  contact: { id: string; name: string | null; phone: string | null } | null
}

function fileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

/**
 * One response: every answer as the person saw the question (the version
 * they filled in), uploaded files (downloaded through the app, signed-in
 * members only), the lead it made, and where it came from. Opened by
 * ?response= so a link from a notification lands here.
 */
export function ResponseDrawer({
  formId,
  responseId,
  canMarkSpam,
  canDelete,
  onClose,
  onStatus,
  onDelete,
}: {
  formId: string
  responseId: string | null
  canMarkSpam: boolean
  canDelete: boolean
  onClose: () => void
  onStatus: (id: string, status: 'new' | 'spam') => Promise<boolean>
  onDelete: (id: string) => Promise<boolean>
}) {
  const t = useTranslations('Forms.responses')
  const format = useFormatter()
  const [detail, setDetail] = useState<ResponseDetail | null>(null)
  const [failed, setFailed] = useState<'notFound' | 'error' | null>(null)
  const [busy, setBusy] = useState(false)

  const load = useCallback(
    async (id: string) => {
      setFailed(null)
      setDetail(null)
      try {
        const res = await fetch(`/api/forms/${formId}/responses/${id}`, { cache: 'no-store' })
        if (res.status === 404) return setFailed('notFound')
        if (!res.ok) throw new Error()
        const body = (await res.json()) as { response: ResponseDetail }
        setDetail(body.response)
      } catch {
        setFailed('error')
      }
    },
    [formId],
  )

  useEffect(() => {
    if (responseId) void load(responseId)
  }, [responseId, load])

  const r = detail && detail.id === responseId ? detail : null
  const yes = t('drawer.yes')

  const setStatus = async (status: 'new' | 'spam') => {
    if (!r) return
    setBusy(true)
    if (await onStatus(r.id, status)) setDetail({ ...r, status })
    setBusy(false)
  }

  const remove = async () => {
    if (!r) return
    setBusy(true)
    await onDelete(r.id)
    setBusy(false)
  }

  const utm = Object.entries(r?.utm ?? {}).filter(([, v]) => v)

  return (
    <Sheet open={Boolean(responseId)} onOpenChange={(open) => !open && onClose()}>
      <SheetContent className="w-full overflow-y-auto sm:max-w-md">
        {failed ? (
          <div className="p-4">
            <SheetTitle className="sr-only">{t('drawer.title')}</SheetTitle>
            {failed === 'notFound' ? (
              <p className="py-8 text-center text-sm text-muted-foreground">{t('drawer.notFound')}</p>
            ) : (
              <ErrorState onRetry={() => responseId && void load(responseId)} />
            )}
          </div>
        ) : !r ? (
          <div className="space-y-3 p-4">
            <SheetTitle className="sr-only">{t('drawer.title')}</SheetTitle>
            <Skeleton className="h-7 w-2/3" />
            <Skeleton className="h-4 w-1/2" />
            <Skeleton className="h-32 w-full" />
          </div>
        ) : (
          <>
            <SheetHeader className="pr-12">
              <SheetTitle className="text-lg font-semibold">{r.name ?? r.phone ?? r.email ?? t('noName')}</SheetTitle>
              <SheetDescription>
                {t('drawer.submitted', {
                  time: format.dateTime(new Date(r.submitted_at), { dateStyle: 'medium', timeStyle: 'short' }),
                })}
                {r.reference ? ` · ${r.reference}` : ''}
              </SheetDescription>
            </SheetHeader>

            <div className="space-y-5 px-4 pb-6">
              {r.status === 'spam' ? (
                <div className="flex items-start gap-2 rounded-lg bg-status-warning-bg px-3 py-2 text-sm text-status-warning">
                  <ShieldAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
                  <span>{r.spam_reason ? t('drawer.spamWithReason', { reason: r.spam_reason }) : t('drawer.spam')}</span>
                </div>
              ) : null}

              <div className="flex flex-wrap gap-2">
                {r.contact ? (
                  <Link
                    href={`/contacts?q=${encodeURIComponent(r.contact.phone || r.contact.name || '')}`}
                    className={buttonVariants({ size: 'sm', variant: 'outline' })}
                  >
                    <User aria-hidden /> {t('drawer.openContact')}
                  </Link>
                ) : null}
                {r.conversation_id ? (
                  <Link href={`/inbox?c=${r.conversation_id}`} className={buttonVariants({ size: 'sm', variant: 'outline' })}>
                    <MessageSquare aria-hidden /> {t('drawer.openInbox')}
                  </Link>
                ) : null}
                {canMarkSpam ? (
                  r.status === 'spam' ? (
                    <Button variant="outline" size="sm" onClick={() => void setStatus('new')} disabled={busy}>
                      <ShieldCheck aria-hidden /> {t('drawer.notSpam')}
                    </Button>
                  ) : (
                    <Button variant="outline" size="sm" onClick={() => void setStatus('spam')} disabled={busy}>
                      <ShieldAlert aria-hidden /> {t('drawer.markSpam')}
                    </Button>
                  )
                ) : null}
                {canDelete ? (
                  <Button
                    variant="outline"
                    size="sm"
                    className="text-destructive hover:text-destructive"
                    onClick={() => void remove()}
                    disabled={busy}
                  >
                    <Trash2 aria-hidden /> {t('drawer.delete')}
                  </Button>
                ) : null}
              </div>

              <Section title={t('drawer.answers')}>
                {r.schema && answerFields(r.schema).length > 0 ? (
                  answerFields(r.schema).map((f) => {
                    const label = f.label.trim() || f.id
                    if (f.type === 'file_upload') {
                      const files = r.files.filter((x) => x.field_id === f.id)
                      return (
                        <div key={f.id} className="space-y-1 text-sm">
                          <dt className="text-muted-foreground">{label}</dt>
                          <dd>
                            {files.length ? (
                              <ul className="space-y-1">
                                {files.map((file) => (
                                  <li key={file.id}>
                                    <a
                                      href={`/api/forms/${formId}/responses/${r.id}/files/${file.id}`}
                                      className="inline-flex max-w-full items-center gap-1.5 font-medium text-primary hover:underline"
                                      download
                                    >
                                      <Download className="size-3.5 shrink-0" aria-hidden />
                                      <span className="truncate">{file.file_name}</span>
                                      <span className="shrink-0 text-xs font-normal text-muted-foreground">{fileSize(file.size_bytes)}</span>
                                    </a>
                                  </li>
                                ))}
                              </ul>
                            ) : (
                              '—'
                            )}
                          </dd>
                        </div>
                      )
                    }
                    return <Field key={f.id} label={label} value={displayValue(f, r.answers?.[f.id], yes)} stacked />
                  })
                ) : (
                  <p className="text-sm text-muted-foreground">{t('drawer.noAnswers')}</p>
                )}
              </Section>

              {r.lead ? (
                <Section title={t('drawer.lead')}>
                  <div className="grid grid-cols-[8rem_1fr] items-center gap-2 text-sm">
                    <dt className="text-muted-foreground">{t('table.leadStatus')}</dt>
                    <dd>
                      <LeadStatusBadge status={r.lead.status as LeadStatus} />
                    </dd>
                  </div>
                  <Field label={t('table.assigned')} value={r.lead.assigned_name ?? (r.lead.assigned_to ? '—' : t('unassigned'))} />
                  <div className="grid grid-cols-[8rem_1fr] items-center gap-2 text-sm">
                    <dt className="text-muted-foreground">{t('table.whatsapp')}</dt>
                    <dd>
                      <AutoMessageStatusIcon
                        status={r.lead.auto_message_status as AutoMessageStatus | null}
                        error={r.lead.auto_message_error}
                      />
                    </dd>
                  </div>
                  <div className="pt-1">
                    <Link href={`/leads?lead=${r.lead.id}`} className="text-sm font-medium text-primary hover:underline">
                      {t('drawer.openLead')}
                    </Link>
                  </div>
                </Section>
              ) : null}

              <Section title={t('drawer.source')}>
                <Field label={t('drawer.page')} value={r.page_url} mono />
                <Field label={t('drawer.referrer')} value={r.referrer} mono />
                {utm.map(([k, v]) => (
                  <Field key={k} label={k} value={v} mono />
                ))}
              </Section>

              {r.whatsapp_consent !== null ? (
                <Section title={t('drawer.consent')}>
                  <div className="grid grid-cols-[8rem_1fr] items-center gap-2 text-sm">
                    <dt className="text-muted-foreground">{t('drawer.whatsappConsent')}</dt>
                    <dd>
                      <Badge variant={r.whatsapp_consent ? 'success' : 'outline'}>{r.whatsapp_consent ? yes : t('drawer.no')}</Badge>
                    </dd>
                  </div>
                  {r.consent_text ? <Field label={t('drawer.consentText')} value={r.consent_text} stacked /> : null}
                </Section>
              ) : null}

              <Separator />
              <p className="text-xs text-muted-foreground">{t('drawer.version', { version: r.form_version })}</p>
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

function Field({ label, value, mono, stacked }: { label: string; value: string | null | undefined; mono?: boolean; stacked?: boolean }) {
  const cls = mono ? 'font-mono text-xs break-all' : 'break-words whitespace-pre-wrap text-foreground'
  if (stacked) {
    return (
      <div className="space-y-0.5 text-sm">
        <dt className="text-muted-foreground">{label}</dt>
        <dd className={cls}>{value || '—'}</dd>
      </div>
    )
  }
  return (
    <div className="grid grid-cols-[8rem_1fr] gap-2 text-sm">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className={cls}>{value || '—'}</dd>
    </div>
  )
}
