'use client'

import { useTranslations } from 'next-intl'

import { BarChart } from '@/components/tremor/bar-chart'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import type { AdsReport } from '@/lib/meta/ads-report'
import { useAdsFormat } from './use-ads-format'

/**
 * Spend and leads per day, as two charts side by side. They are
 * different units (money vs count), so they never share an axis.
 * Single series each: the card title names it, no legend needed.
 */
export function AdsCharts({ report, currency }: { report: AdsReport | null; currency: string | null }) {
  const t = useTranslations('Ads.charts')
  const f = useAdsFormat(currency)
  const long = (report?.series.length ?? 0) > 14

  const data = (report?.series ?? []).map((p) => ({
    label: f.day(p.date, !long),
    [t('spend')]: p.spend,
    [t('leads')]: p.leads,
  }))

  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <ChartCard title={t('spendTitle')} description={currency ? t('spendDescription', { currency }) : t('mixedCurrency')}>
        {!report ? (
          <Skeleton className="h-[220px] w-full" />
        ) : (
          <BarChart
            className="h-[220px]"
            data={data}
            index="label"
            categories={[t('spend')]}
            colors={['violet']}
            showLegend={false}
            yAxisWidth={56}
            valueFormatter={(v) => (currency ? f.money(v) : f.count(v))}
            yAxisFormatter={(v) => (currency ? f.compactMoney(v) : f.compact(v))}
          />
        )}
      </ChartCard>
      <ChartCard title={t('leadsTitle')} description={t('leadsDescription')}>
        {!report ? (
          <Skeleton className="h-[220px] w-full" />
        ) : (
          <BarChart
            className="h-[220px]"
            data={data}
            index="label"
            categories={[t('leads')]}
            colors={['teal']}
            showLegend={false}
            yAxisWidth={40}
            allowDecimals={false}
            valueFormatter={(v) => f.count(v)}
          />
        )}
      </ChartCard>
    </div>
  )
}

function ChartCard({ title, description, children }: { title: string; description: string; children: React.ReactNode }) {
  return (
    <Card className="rounded-2xl">
      <CardHeader>
        <CardTitle className="font-semibold">{title}</CardTitle>
        <CardDescription>{description}</CardDescription>
      </CardHeader>
      <CardContent>{children}</CardContent>
    </Card>
  )
}
