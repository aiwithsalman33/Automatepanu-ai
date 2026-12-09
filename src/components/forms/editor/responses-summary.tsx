'use client'

import { useTranslations } from 'next-intl'
import { CalendarDays, CalendarRange, Inbox, ShieldAlert } from 'lucide-react'

import { Card } from '@/components/ui/card'
import { EmptyState } from '@/components/ui/empty-state'
import { Skeleton } from '@/components/ui/skeleton'
import { StatStrip } from '@/components/ui/stat-strip'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import type { QuestionSummary } from '@/lib/forms/responses-summary'

export interface SummaryResponse {
  counts: { total: number; today: number; week: number; spam: number }
  sampled: number
  questions: QuestionSummary[]
}

type T = ReturnType<typeof useTranslations<'Forms.responses'>>

function pct(count: number, of: number): number {
  return of ? Math.round((count / of) * 100) : 0
}

/** Counts at the top of the Responses tab (both views). */
export function ResponsesStats({ counts }: { counts: SummaryResponse['counts'] | null }) {
  const t = useTranslations('Forms.responses.stats')
  return (
    <StatStrip
      items={
        counts
          ? [
              { key: 'total', label: t('total'), value: counts.total.toLocaleString(), icon: Inbox, tone: 'indigo' },
              { key: 'today', label: t('today'), value: counts.today.toLocaleString(), icon: CalendarDays, tone: 'sky' },
              { key: 'week', label: t('week'), value: counts.week.toLocaleString(), icon: CalendarRange, tone: 'emerald' },
              { key: 'spam', label: t('spam'), value: counts.spam.toLocaleString(), icon: ShieldAlert, tone: 'slate' },
            ]
          : null
      }
    />
  )
}

/**
 * How the answers split, question by question: a bar per option for
 * choice questions, a column per point for scales and ratings, the latest
 * few answers for text. One series each, so one colour and no legend:
 * every bar carries its count and share as text, and the table view has
 * every answer.
 */
export function ResponsesSummary({
  data,
  onShowTable,
}: {
  data: SummaryResponse | null
  onShowTable: () => void
}) {
  const t = useTranslations('Forms.responses')

  if (!data) {
    return (
      <div className="grid gap-4 lg:grid-cols-2">
        {Array.from({ length: 4 }).map((_, i) => (
          <Skeleton key={i} className="h-48 rounded-2xl" />
        ))}
      </div>
    )
  }
  if (data.counts.total === 0) {
    return <EmptyState compact icon={Inbox} title={t('emptyTitle')} description={t('summary.emptyDescription')} />
  }
  if (data.questions.length === 0) {
    return <EmptyState compact icon={Inbox} title={t('summary.noQuestions')} />
  }

  return (
    <div className="space-y-3">
      {data.sampled < data.counts.total ? (
        <p className="text-xs text-muted-foreground">{t('summary.sampled', { count: data.sampled })}</p>
      ) : null}
      <div className="grid gap-4 lg:grid-cols-2">
        {data.questions.map((q) => (
          <Card key={q.id} className="gap-3 rounded-2xl px-5 py-4">
            <div className="space-y-0.5">
              <h3 className="text-sm font-semibold text-foreground">{q.label}</h3>
              <p className="text-xs text-muted-foreground">{t('summary.answered', { count: q.answered })}</p>
            </div>
            {q.answered === 0 ? (
              <p className="text-sm text-muted-foreground">{t('summary.noAnswers')}</p>
            ) : q.kind === 'choice' ? (
              <ChoiceBars q={q} t={t} />
            ) : q.kind === 'scale' ? (
              <ScaleColumns q={q} t={t} />
            ) : q.kind === 'text' ? (
              <div className="space-y-2">
                <ul className="space-y-1.5">
                  {q.samples.map((s, i) => (
                    <li key={i} className="rounded-lg bg-muted/60 px-3 py-2 text-sm break-words whitespace-pre-wrap text-foreground">
                      {s}
                    </li>
                  ))}
                </ul>
                {q.answered > q.samples.length ? (
                  <button type="button" onClick={onShowTable} className="text-xs font-medium text-primary hover:underline">
                    {t('summary.seeAll', { count: q.answered })}
                  </button>
                ) : null}
              </div>
            ) : (
              <p className="text-sm text-muted-foreground">
                {q.type === 'file_upload' ? t('summary.filesNote') : t('summary.contactNote')}
              </p>
            )}
          </Card>
        ))}
      </div>
    </div>
  )
}

function ChoiceBars({ q, t }: { q: Extract<QuestionSummary, { kind: 'choice' }>; t: T }) {
  const max = Math.max(1, ...q.options.map((o) => o.count))
  return (
    <ul className="space-y-2" aria-label={q.label}>
      {q.options.map((o) => {
        const share = pct(o.count, q.answered)
        const label = t('summary.bar', { label: o.label, count: o.count, percent: share })
        return (
          <li key={o.id}>
            <Tooltip>
              <TooltipTrigger
                render={<div />}
                className="group block w-full rounded-md focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                tabIndex={0}
                aria-label={label}
              >
                <div className="flex items-baseline justify-between gap-3 text-sm">
                  <span className="min-w-0 truncate text-foreground">{o.label}</span>
                  <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                    {o.count.toLocaleString()} · {share}%
                  </span>
                </div>
                <div className="mt-1 h-2 w-full rounded-full bg-muted" aria-hidden>
                  <div
                    className="h-2 rounded-full bg-chart-1 transition-opacity group-hover:opacity-80"
                    style={{ width: `${(o.count / max) * 100}%`, minWidth: o.count ? '4px' : 0 }}
                  />
                </div>
              </TooltipTrigger>
              <TooltipContent>{label}</TooltipContent>
            </Tooltip>
          </li>
        )
      })}
    </ul>
  )
}

function ScaleColumns({ q, t }: { q: Extract<QuestionSummary, { kind: 'scale' }>; t: T }) {
  const max = Math.max(1, ...q.counts.map((c) => c.count))
  return (
    <div className="space-y-3">
      {q.average !== null ? (
        <p className="text-sm text-muted-foreground">
          <span className="text-2xl font-semibold text-foreground tabular-nums">{q.average}</span>{' '}
          {t('summary.average', { max: q.max })}
        </p>
      ) : null}
      <ul className="flex h-32 items-end gap-0.5" aria-label={q.label}>
        {q.counts.map((c) => {
          const label = t('summary.bar', { label: String(c.value), count: c.count, percent: pct(c.count, q.answered) })
          return (
            <li key={c.value} className="flex h-full min-w-0 flex-1 flex-col items-center justify-end gap-1">
              <Tooltip>
                <TooltipTrigger
                  render={<div />}
                  className="group flex h-full w-full flex-col items-center justify-end gap-1 rounded-md focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                  tabIndex={0}
                  aria-label={label}
                >
                  <span className="text-[11px] text-muted-foreground tabular-nums" aria-hidden>
                    {c.count || ''}
                  </span>
                  <div
                    aria-hidden
                    className="w-full max-w-10 rounded-t bg-chart-1 transition-opacity group-hover:opacity-80"
                    style={{ height: `${(c.count / max) * 80}%`, minHeight: c.count ? '4px' : 0 }}
                  />
                </TooltipTrigger>
                <TooltipContent>{label}</TooltipContent>
              </Tooltip>
              <span className="text-xs text-muted-foreground tabular-nums" aria-hidden>
                {c.value}
              </span>
            </li>
          )
        })}
      </ul>
    </div>
  )
}
