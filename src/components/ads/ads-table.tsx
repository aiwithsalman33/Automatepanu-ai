'use client'

import { useMemo, useState, type ReactNode } from 'react'
import { ArrowDown, ArrowUp, ChevronRight } from 'lucide-react'
import { useTranslations } from 'next-intl'

import { Badge } from '@/components/ui/badge'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import {
  derive,
  costPerDeal,
  sortRows,
  sumRows,
  type AdsLevel,
  type AdsReport,
  type AdsRow,
  type LeadQuality,
  type SortKey,
} from '@/lib/meta/ads-report'
import { cn } from '@/lib/utils'
import { useAdsFormat } from './use-ads-format'

interface Column {
  key: SortKey
  numeric: boolean
}

const COLUMNS: Column[] = [
  { key: 'name', numeric: false },
  { key: 'spend', numeric: true },
  { key: 'impressions', numeric: true },
  { key: 'clicks', numeric: true },
  { key: 'ctr', numeric: true },
  { key: 'cpc', numeric: true },
  { key: 'leads', numeric: true },
  { key: 'cpl', numeric: true },
  { key: 'quality', numeric: true },
]

/**
 * Campaigns, ad sets or ads for the period, sortable by any column, with
 * a totals line. Campaign rows open their ad sets; ad set rows their ads.
 */
export function AdsTable({
  report,
  level,
  currency,
  onDrill,
}: {
  report: AdsReport | null
  level: AdsLevel
  currency: string | null
  onDrill: (row: AdsRow) => void
}) {
  const t = useTranslations('Ads.table')
  const f = useAdsFormat(currency)
  const [sort, setSort] = useState<{ key: SortKey; dir: 'asc' | 'desc' }>({ key: 'spend', dir: 'desc' })

  const rows = useMemo(() => (report ? sortRows(report.rows, sort.key, sort.dir) : []), [report, sort])
  const totals = useMemo(() => sumRows(rows), [rows])
  const canDrill = level !== 'ad'

  const toggle = (key: SortKey) =>
    setSort((s) => (s.key === key ? { key, dir: s.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: key === 'name' ? 'asc' : 'desc' }))

  /** Deals and the spend per deal, over how many CRM leads replied on WhatsApp. */
  const quality = (q: LeadQuality | null | undefined, spend: number): ReactNode => {
    if (!q || q.crm === 0) return '—'
    const cost = costPerDeal(spend, q)
    return (
      <>
        <span className="block whitespace-nowrap">
          {cost === null ? t('qualityNoDeals') : t('qualityDeals', { count: q.deals, cost: f.unitMoney(cost) })}
        </span>
        <span className="block text-xs font-normal whitespace-nowrap text-muted-foreground">
          {t('qualityReplied', { replied: q.replied, crm: q.crm })}
        </span>
      </>
    )
  }

  const cells = (r: Pick<AdsRow, 'spend' | 'impressions' | 'clicks' | 'leads' | 'quality'>): ReactNode[] => {
    const d = derive(r)
    return [
      f.money(r.spend),
      f.count(r.impressions),
      f.count(r.clicks),
      f.percent(d.ctr),
      f.unitMoney(d.cpc),
      f.count(r.leads),
      f.unitMoney(d.cpl),
      quality(r.quality, r.spend),
    ]
  }

  return (
    <Card className="rounded-2xl">
      <CardHeader>
        <CardTitle className="font-semibold">{t(`title.${level}`)}</CardTitle>
        <CardDescription>
          {report?.rowsTruncated ? t('truncated') : canDrill ? t(`hint.${level}`) : t('hint.ad')}
        </CardDescription>
      </CardHeader>
      <CardContent className="px-0">
        {!report ? (
          <div className="space-y-2 px-6">
            {Array.from({ length: 5 }).map((_, i) => (
              <Skeleton key={i} className="h-9 w-full" />
            ))}
          </div>
        ) : rows.length === 0 ? (
          <p className="px-6 py-8 text-center text-sm text-muted-foreground">{t('empty')}</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                {COLUMNS.map((c) => {
                  const active = sort.key === c.key
                  return (
                    <TableHead
                      key={c.key}
                      aria-sort={active ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}
                      className={cn(c.numeric && 'text-right', c.key === 'name' && 'pl-6')}
                    >
                      <button
                        type="button"
                        onClick={() => toggle(c.key)}
                        className={cn(
                          'inline-flex items-center gap-1 rounded-sm font-medium hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
                          active ? 'text-foreground' : 'text-muted-foreground',
                        )}
                      >
                        {c.key === 'name' ? t(`column.${level}`) : t(`column.${c.key}`)}
                        {active ? (
                          sort.dir === 'asc' ? <ArrowUp className="size-3.5" aria-hidden /> : <ArrowDown className="size-3.5" aria-hidden />
                        ) : null}
                      </button>
                    </TableHead>
                  )
                })}
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((r) => (
                <TableRow key={r.id}>
                  <TableCell className="max-w-[22rem] pl-6">
                    {canDrill ? (
                      <button
                        type="button"
                        onClick={() => onDrill(r)}
                        className="group flex max-w-full items-center gap-1 rounded-sm text-left focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                      >
                        <RowName row={r} />
                        <ChevronRight className="size-4 shrink-0 text-muted-foreground group-hover:text-foreground" aria-hidden />
                      </button>
                    ) : (
                      <RowName row={r} />
                    )}
                  </TableCell>
                  {cells(r).map((v, i) => (
                    <TableCell key={i} className="text-right">
                      {v}
                    </TableCell>
                  ))}
                </TableRow>
              ))}
            </TableBody>
            <TableFooter>
              <TableRow>
                <TableCell className="pl-6 font-semibold">{t('total', { count: rows.length })}</TableCell>
                {cells({ ...totals, quality: report.qualityTotals }).map((v, i) => (
                  <TableCell key={i} className="text-right font-semibold">
                    {v}
                  </TableCell>
                ))}
              </TableRow>
            </TableFooter>
          </Table>
        )}
      </CardContent>
    </Card>
  )
}

const STATUS_VARIANT: Record<string, 'soft' | 'secondary' | 'success' | 'outline' | 'danger'> = {
  ACTIVE: 'success',
  PAUSED: 'secondary',
  CAMPAIGN_PAUSED: 'secondary',
  IN_PROCESS: 'soft',
  PENDING_REVIEW: 'soft',
  WITH_ISSUES: 'danger',
  DISAPPROVED: 'danger',
  ARCHIVED: 'outline',
  DELETED: 'outline',
}

function RowName({ row }: { row: AdsRow }) {
  const t = useTranslations('Ads.table')
  const status = row.status && t.has(`status.${row.status}`) ? row.status : null
  return (
    <span className="min-w-0">
      <span className="flex min-w-0 items-center gap-2">
        <span className="truncate font-medium text-foreground">{row.name ?? t('unnamed', { id: row.id })}</span>
        {status ? (
          <Badge variant={STATUS_VARIANT[status] ?? 'outline'} className="shrink-0">
            {t(`status.${status}`)}
          </Badge>
        ) : null}
      </span>
      {row.parentName ? <span className="block truncate text-xs text-muted-foreground">{row.parentName}</span> : null}
    </span>
  )
}
