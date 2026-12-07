'use client'

import { useFormatter, useTranslations } from 'next-intl'

import { formatCurrency } from '@/lib/currency'
import { compare, seriesValues, type DashboardOverview } from '@/lib/dashboard/overview'
import { CheckCircle2, MessageSquarePlus, Timer, Trophy } from 'lucide-react'
import { KpiPanel, KpiTile, KpiTileSkeleton, TargetBar } from './kpi-tile'
import { Sparkline } from '@/components/ui/sparkline'
import { useFormatDuration } from './use-format-duration'

/**
 * The four headline numbers for the period: new conversations, median
 * first reply (against the target), resolved and deals won. Broadcast
 * results live on the Campaigns card.
 */
export function KpiRow({
  data,
  currency,
  bare = false,
}: {
  data: DashboardOverview | null
  currency: string
  /** Render without a frame, inside the caller's card. */
  bare?: boolean
}) {
  const t = useTranslations('Dashboard.overview.kpi')
  const format = useFormatter()
  const formatDuration = useFormatDuration()

  if (!data) {
    return (
      <KpiPanel busy bare={bare}>
        {Array.from({ length: 4 }).map((_, i) => (
          <KpiTileSkeleton key={i} />
        ))}
      </KpiPanel>
    )
  }

  const { kpis, replies, volume } = data
  const comparisonLabel = t(`vsPrevious.${data.days}`)

  return (
    <KpiPanel bare={bare}>
      <KpiTile
        title={t('newConversations')}
        icon={MessageSquarePlus}
        tone="indigo"
        info={t('newConversationsInfo')}
        value={format.number(kpis.newConversations)}
        change={compare(kpis.newConversations, kpis.newConversationsPrevious)}
        comparisonLabel={comparisonLabel}
        footer={<Sparkline values={seriesValues(volume.series, 'newConversations')} />}
      />
      <KpiTile
        title={t('medianReply')}
        icon={Timer}
        tone="sky"
        info={t('medianReplyInfo')}
        value={replies.medianHuman == null ? t('none') : formatDuration(replies.medianHuman)}
        change={compare(replies.medianHuman, replies.medianHumanPrevious, true)}
        comparisonLabel={comparisonLabel}
        footer={<TargetBar value={replies.medianHuman} target={data.replyTargetMinutes} />}
      />
      <KpiTile
        title={t('resolved')}
        icon={CheckCircle2}
        tone="emerald"
        info={t('resolvedInfo')}
        value={format.number(kpis.resolved)}
        change={compare(kpis.resolved, kpis.resolvedPrevious)}
        comparisonLabel={comparisonLabel}
        footer={<Sparkline values={seriesValues(volume.series, 'resolved')} />}
      />
      <KpiTile
        title={t('dealsWon')}
        icon={Trophy}
        tone="amber"
        info={t('dealsWonInfo')}
        value={format.number(kpis.dealsWon)}
        unit={formatCurrency(kpis.dealsWonValue, currency)}
        change={compare(kpis.dealsWon, kpis.dealsWonPrevious)}
        comparisonLabel={comparisonLabel}
        footer={<Sparkline values={seriesValues(volume.series, 'dealsWon')} />}
      />
    </KpiPanel>
  )
}
