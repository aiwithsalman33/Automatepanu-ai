'use client'

import { Target } from 'lucide-react'
import { useEffect, useState } from 'react'
import Link from 'next/link'
import { useFormatter, useNow, useTranslations } from 'next-intl'

import { buttonVariants } from '@/components/ui/button'
import { Card, CardAction, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { LeadStatusBadge } from '@/components/leads/lead-status'
import type { LeadStatus } from '@/lib/meta/leads-query'
import { cn } from '@/lib/utils'

interface Summary {
  connected: boolean
  today: number
  last7: number
  prev7: number
  newCount: number
  replied7: number
  costPerLead: { value: number; currency: string } | null
  latest: { id: string; full_name: string | null; phone: string | null; email: string | null; created_time: string; status: LeadStatus }[]
}

/**
 * Home card: Meta leads this week (vs last), cost per lead from
 * the Ads report, how many replied on WhatsApp, how many are still New,
 * and the latest three. Hidden for workspaces that never connected Meta and have
 * no leads, so it doesn't nag anyone who doesn't run lead ads.
 */
export function LeadsCard() {
  const t = useTranslations('Dashboard.overview.leads')
  const tl = useTranslations('Leads')
  const format = useFormatter()
  const now = useNow({ updateInterval: 60_000 })
  const [data, setData] = useState<Summary | null>(null)
  const [hidden, setHidden] = useState(false)

  useEffect(() => {
    let cancelled = false
    const tz = encodeURIComponent(Intl.DateTimeFormat().resolvedOptions().timeZone)
    fetch(`/api/leads/summary?tz=${tz}`, { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((s: Summary) => {
        if (cancelled) return
        if (!s.connected && s.last7 === 0 && s.latest.length === 0) setHidden(true)
        else setData(s)
      })
      .catch(() => !cancelled && setHidden(true))
    return () => {
      cancelled = true
    }
  }, [])

  if (hidden) return null
  const delta = data && data.prev7 > 0 ? (data.last7 - data.prev7) / data.prev7 : null

  return (
    <Card className="h-full rounded-2xl">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 font-semibold">
          <Target className="size-4 text-primary" aria-hidden />
          {t('title')}
        </CardTitle>
        <CardAction>
          <Link href="/leads" className={buttonVariants({ variant: 'ghost', size: 'sm' })}>
            {t('viewAll')}
          </Link>
        </CardAction>
      </CardHeader>
      <CardContent className="space-y-3">
        {!data ? (
          <>
            <Skeleton className="h-8 w-24" />
            <Skeleton className="h-16 w-full" />
          </>
        ) : (
          <>
            <dl className="grid grid-cols-3 gap-x-4">
              <Figure
                label={t('thisWeek')}
                value={format.number(data.last7)}
                hint={
                  delta !== null ? (
                    <span
                      className={cn(
                        Math.round(delta * 100) === 0 ? 'text-muted-foreground' : delta > 0 ? 'text-status-good-text' : 'text-status-critical',
                      )}
                    >
                      {/* The figure is short enough for a third of the card;
                          the full sentence is the tooltip and screen-reader text. */}
                      <span aria-hidden title={Math.round(delta * 100) === 0 ? t('noChange') : t('vsPrevious', { change: format.number(delta, { style: 'percent', maximumFractionDigits: 0, signDisplay: 'exceptZero' }) })}>
                        {format.number(delta, { style: 'percent', maximumFractionDigits: 0, signDisplay: 'exceptZero' })}
                      </span>
                      <span className="sr-only">
                        {Math.round(delta * 100) === 0
                          ? t('noChange')
                          : t('vsPrevious', { change: format.number(delta, { style: 'percent', maximumFractionDigits: 0, signDisplay: 'exceptZero' }) })}
                      </span>
                    </span>
                  ) : null
                }
              />
              <Figure
                label={t('costPerLead')}
                value={
                  data.costPerLead
                    ? format.number(data.costPerLead.value, { style: 'currency', currency: data.costPerLead.currency, maximumFractionDigits: 2 })
                    : '—'
                }
              />
              <Figure
                label={t('responseRate')}
                value={data.last7 > 0 ? format.number(data.replied7 / data.last7, { style: 'percent', maximumFractionDigits: 0 }) : '—'}
                hint={data.last7 > 0 ? <span className="text-muted-foreground">{t('responseRateHint', { replied: data.replied7, total: data.last7 })}</span> : null}
              />
            </dl>
            {data.newCount > 0 ? (
              <Link href="/leads?status=new" className="block text-sm text-primary hover:underline">
                {t('awaiting', { count: data.newCount })}
              </Link>
            ) : null}
            {data.latest.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t('empty')}</p>
            ) : (
              <ul className="divide-y divide-border">
                {data.latest.map((l) => (
                  <li key={l.id}>
                    <Link href={`/leads?lead=${l.id}`} className="flex items-center gap-2 py-2 text-sm hover:text-primary">
                      <span className="min-w-0 flex-1 truncate font-medium">{l.full_name ?? l.phone ?? l.email ?? tl('noName')}</span>
                      <LeadStatusBadge status={l.status} />
                      <span className="shrink-0 text-xs text-muted-foreground">{format.relativeTime(new Date(l.created_time), now)}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </CardContent>
    </Card>
  )
}

function Figure({ label, value, hint }: { label: string; value: string; hint?: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="text-xl font-semibold tabular-nums">{value}</dd>
      {hint ? <dd className="truncate text-xs font-medium">{hint}</dd> : null}
    </div>
  )
}
