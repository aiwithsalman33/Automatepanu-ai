'use client'

import Link from 'next/link'
import { useState, type ReactNode } from 'react'
import { useTranslations } from 'next-intl'

import type { DashboardOverview } from '@/lib/dashboard/overview'
import { minutesBetween } from '@/lib/dashboard/overview'
import { cn } from '@/lib/utils'
import { FailedMessagesDialog } from './failed-messages-dialog'
import { useFormatDuration } from './use-format-duration'

type Tone = 'critical' | 'serious' | 'calm'

const DOT: Record<Tone, string> = {
  critical: 'bg-status-critical',
  serious: 'bg-status-serious',
  calm: 'bg-muted-foreground/50',
}

const ITEM_CLASS =
  'inline-flex h-8 items-center gap-2 rounded-md border border-border bg-background px-2.5 text-sm text-foreground transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none'

function Item({ tone, children }: { tone: Tone; children: ReactNode }) {
  return (
    <>
      <span className={cn('size-2 shrink-0 rounded-full', DOT[tone])} aria-hidden />
      <span className="tabular-nums">{children}</span>
    </>
  )
}

/**
 * "Needs attention" strip: chats waiting for a reply, unassigned chats,
 * reply windows closing and failed messages. Only the non-zero ones are
 * listed, and the strip is hidden when there is nothing to act on (the
 * header line already says nobody is waiting). Each item opens the
 * matching inbox view; failed messages open the error-code dialog.
 */
export function AttentionRow({ data, now }: { data: DashboardOverview | null; now: number }) {
  const t = useTranslations('Dashboard.overview.attention')
  const formatDuration = useFormatDuration()
  const [failedOpen, setFailedOpen] = useState(false)

  if (!data) return null
  const a = data.attention
  if (a.waiting + a.unassigned + a.windowsClosing + a.failed === 0) return null

  const oldest = a.oldestWaitingSince ? formatDuration(minutesBetween(a.oldestWaitingSince, now)) : null

  return (
    <section
      aria-label={t('title')}
      className="flex flex-wrap items-center gap-2 rounded-xl border border-border bg-card px-3 py-2.5"
    >
      <h2 className="px-1 text-sm font-medium text-muted-foreground">{t('title')}</h2>
      {a.waiting > 0 ? (
        <Link href="/inbox?filter=waiting" className={ITEM_CLASS}>
          <Item tone={a.waitingOverTarget > 0 ? 'critical' : 'serious'}>
            {t('waitingCount', { count: a.waiting })}
            {oldest ? <span className="text-muted-foreground"> · {t('oldest', { wait: oldest })}</span> : null}
          </Item>
        </Link>
      ) : null}
      {a.unassigned > 0 ? (
        <Link href="/inbox?filter=unassigned" className={ITEM_CLASS}>
          <Item tone="calm">{t('unassignedCount', { count: a.unassigned })}</Item>
        </Link>
      ) : null}
      {a.windowsClosing > 0 ? (
        <Link href="/inbox?filter=expiring" className={ITEM_CLASS}>
          <Item tone="serious">{t('closingCount', { count: a.windowsClosing })}</Item>
        </Link>
      ) : null}
      {a.failed > 0 ? (
        <>
          <button type="button" className={ITEM_CLASS} onClick={() => setFailedOpen(true)} aria-haspopup="dialog">
            <Item tone="critical">{t('failedCount', { count: a.failed })}</Item>
          </button>
          <FailedMessagesDialog
            open={failedOpen}
            onOpenChange={setFailedOpen}
            messages={a.failedMessages}
            total={a.failed}
          />
        </>
      ) : null}
    </section>
  )
}
