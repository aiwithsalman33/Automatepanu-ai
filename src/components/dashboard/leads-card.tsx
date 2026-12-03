'use client'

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
  last7: number
  prev7: number
  newCount: number
  latest: { id: string; full_name: string | null; phone: string | null; email: string | null; created_time: string; status: LeadStatus }[]
}

/**
 * Home card: Meta leads this week vs last, how many are still New, the
 * latest three. Hidden for workspaces that never connected Meta and have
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
    fetch('/api/leads/summary', { cache: 'no-store' })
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
    <Card className="h-full rounded-2xl" size="sm">
      <CardHeader>
        <CardTitle className="font-semibold">{t('title')}</CardTitle>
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
            <div className="flex items-baseline gap-3">
              <span className="text-2xl font-semibold tabular-nums">{format.number(data.last7)}</span>
              <span className="text-sm text-muted-foreground">{t('last7')}</span>
              {delta !== null ? (
                <span
                  className={cn(
                    'ml-auto text-xs font-medium',
                    Math.round(delta * 100) === 0 ? 'text-muted-foreground' : delta > 0 ? 'text-status-good-text' : 'text-status-critical',
                  )}
                >
                  {Math.round(delta * 100) === 0
                    ? t('noChange')
                    : t('vsPrevious', { change: format.number(delta, { style: 'percent', maximumFractionDigits: 0, signDisplay: 'exceptZero' }) })}
                </span>
              ) : null}
            </div>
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
