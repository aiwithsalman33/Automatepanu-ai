'use client'

import { useTranslations } from 'next-intl'

import { SegmentedControl } from '@/components/ui/segmented-control'
import { Skeleton } from '@/components/ui/skeleton'
import {
  OVERVIEW_RANGES,
  minutesBetween,
  needsSetup,
  type DashboardOverview,
  type OverviewRange,
} from '@/lib/dashboard/overview'
import { useFormatDuration } from './use-format-duration'
import { WhatsAppHealthChip } from './whatsapp-health-chip'
import { MetaHealthChip } from './meta-health-chip'

/**
 * What needs attention in one line, the WhatsApp and Meta health chips
 * and the range picker. The page title ("Home") is in the top bar, and
 * "+ New" lives there too.
 */
export function OverviewHeader({
  data,
  now,
  range,
  onRangeChange,
}: {
  data: DashboardOverview | null
  now: number
  range: OverviewRange
  onRangeChange: (range: OverviewRange) => void
}) {
  const t = useTranslations('Dashboard.overview.header')
  const formatDuration = useFormatDuration()

  let context: string | null = null
  if (data) {
    const a = data.attention
    if (needsSetup(data.setup)) context = t('contextSetup')
    else if (a.waiting > 0 && a.oldestWaitingSince)
      context = t('contextWaiting', {
        count: a.waiting,
        wait: formatDuration(minutesBetween(a.oldestWaitingSince, now)),
      })
    else context = t('contextClear')
  }

  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="min-w-0">
        {data ? (
          <p className="text-sm text-muted-foreground">{context}</p>
        ) : (
          <Skeleton className="h-4 w-72 max-w-full" aria-busy="true" />
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <WhatsAppHealthChip />
        <MetaHealthChip />
        <SegmentedControl
          variant="chips"
          aria-label={t('rangeLabel')}
          value={String(range)}
          onValueChange={(v) => onRangeChange(Number(v) as OverviewRange)}
          options={OVERVIEW_RANGES.map((r) => ({ value: String(r), label: t(`range.${r}`) }))}
        />
      </div>
    </div>
  )
}
