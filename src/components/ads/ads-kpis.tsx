'use client'

import { useTranslations } from 'next-intl'

import { Eye, Gauge, Wallet, MousePointerClick, Target, Users } from 'lucide-react'
import { KpiPanel, KpiTile, KpiTileSkeleton } from '@/components/dashboard/kpi-tile'
import { Sparkline } from '@/components/ui/sparkline'
import { compare } from '@/lib/dashboard/overview'
import { derive, type AdsReport } from '@/lib/meta/ads-report'
import { useAdsFormat } from './use-ads-format'

const COLUMNS = 'sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-6'

/**
 * Headline numbers for the period, each against the same number of days
 * before it. Spend and cost metrics are in the ad account's currency;
 * with mixed currencies they show "—" (the page asks to pick one).
 */
export function AdsKpis({ report, currency, days }: { report: AdsReport | null; currency: string | null; days: number }) {
  const t = useTranslations('Ads.kpi')
  const f = useAdsFormat(currency)

  if (!report) {
    return (
      <KpiPanel columns={COLUMNS}>
        {Array.from({ length: 6 }).map((_, i) => (
          <KpiTileSkeleton key={i} />
        ))}
      </KpiPanel>
    )
  }

  const cur = report.totals
  const prev = report.previous
  const hasPrev = prev.days > 0
  const d = derive(cur)
  const dp = derive(prev)
  const c = (a: number | null, b: number | null, lowerIsBetter = false) =>
    compare(a, hasPrev ? b : null, lowerIsBetter)
  const comparisonLabel = t('vsPrevious', { days })
  const spark = (key: 'spend' | 'leads' | 'clicks' | 'impressions') => (
    <Sparkline values={report.series.map((p) => p[key])} />
  )
  const money = currency ? f.money(cur.spend) : '—'

  return (
    <KpiPanel columns={COLUMNS}>
      <KpiTile
        title={t('spend')}
        icon={Wallet}
        tone="indigo"
        info={t('spendInfo')}
        value={money}
        change={currency ? c(cur.spend, prev.spend) : compare(null, null)}
        comparisonLabel={comparisonLabel}
        footer={spark('spend')}
      />
      <KpiTile
        title={t('leads')}
        icon={Users}
        tone="violet"
        info={t('leadsInfo')}
        value={f.count(cur.leads)}
        change={c(cur.leads, prev.leads)}
        comparisonLabel={comparisonLabel}
        footer={spark('leads')}
      />
      <KpiTile
        title={t('cpl')}
        icon={Target}
        tone="sky"
        info={t('cplInfo')}
        value={f.unitMoney(d.cpl)}
        change={currency ? c(d.cpl, dp.cpl, true) : compare(null, null)}
        comparisonLabel={comparisonLabel}
        footer={<p className="pt-3 text-xs text-muted-foreground">{t('cplFooter')}</p>}
      />
      <KpiTile
        title={t('ctr')}
        icon={Gauge}
        tone="emerald"
        info={t('ctrInfo')}
        value={f.percent(d.ctr)}
        change={c(d.ctr, dp.ctr)}
        comparisonLabel={comparisonLabel}
        footer={
          <p className="pt-3 text-xs text-muted-foreground tabular-nums">
            {t('cpc', { value: f.unitMoney(d.cpc) })}
          </p>
        }
      />
      <KpiTile
        title={t('clicks')}
        icon={MousePointerClick}
        tone="amber"
        info={t('clicksInfo')}
        value={f.count(cur.clicks)}
        change={c(cur.clicks, prev.clicks)}
        comparisonLabel={comparisonLabel}
        footer={spark('clicks')}
      />
      <KpiTile
        title={t('impressions')}
        icon={Eye}
        tone="slate"
        info={t('impressionsInfo')}
        value={f.compact(cur.impressions)}
        change={c(cur.impressions, prev.impressions)}
        comparisonLabel={comparisonLabel}
        footer={
          <p className="pt-3 text-xs text-muted-foreground tabular-nums">
            {t('cpm', { value: f.unitMoney(d.cpm) })}
          </p>
        }
      />
    </KpiPanel>
  )
}
