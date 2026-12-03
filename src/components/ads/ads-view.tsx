'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { useRouter, useSearchParams } from 'next/navigation'
import { useFormatter, useNow, useTranslations } from 'next-intl'
import { toast } from 'sonner'
import { AlertTriangle, ChartColumn, ChevronRight, Loader2, Plug, RefreshCw } from 'lucide-react'

import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button, buttonVariants } from '@/components/ui/button'
import { EmptyState } from '@/components/ui/empty-state'
import { ErrorState } from '@/components/ui/error-state'
import { SegmentedControl } from '@/components/ui/segmented-control'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import {
  ADS_PRESETS,
  presetRange,
  type AdsLevel,
  type AdsPreset,
  type AdsResponse,
  type AdsRow,
  attributionKey,
} from '@/lib/meta/ads-report'
import { AdsCharts } from './ads-charts'
import { AdsKpis } from './ads-kpis'
import { AdsTable } from './ads-table'

const POLL_SYNCING_MS = 15_000

function parsePreset(raw: string | null): AdsPreset {
  const n = Number(raw)
  return (ADS_PRESETS as readonly number[]).includes(n) ? (n as AdsPreset) : 30
}

/**
 * The Ads page: Meta ad results for the selected ad accounts, from the
 * insights cache. Filters live in the URL (shareable, back button works):
 * ?range=7|14|30|90&account=act_…&campaign=…&campaignName=…&adset=…&adsetName=…
 */
export function AdsView() {
  const t = useTranslations('Ads')
  const tErr = useTranslations('Api.meta.errors')
  const format = useFormatter()
  // Ticks once a minute so "Updated 5 minutes ago" stays true.
  const now = useNow({ updateInterval: 60_000 })
  const router = useRouter()
  const params = useSearchParams()

  const preset = parsePreset(params.get('range'))
  const accountParam = params.get('account')
  const campaign = params.get('campaign')
  const campaignName = params.get('campaignName')
  const adset = params.get('adset')
  const adsetName = params.get('adsetName')
  const level: AdsLevel = adset ? 'ad' : campaign ? 'adset' : 'campaign'

  const [data, setData] = useState<AdsResponse | null>(null)
  const [failed, setFailed] = useState<string | null>(null)
  const [syncing, setSyncing] = useState(false)
  const requestRef = useRef(0)

  const setParams = useCallback(
    (patch: Record<string, string | null>) => {
      const next = new URLSearchParams(params.toString())
      for (const [k, v] of Object.entries(patch)) {
        if (v === null) next.delete(k)
        else next.set(k, v)
      }
      router.replace(`/ads?${next.toString()}`, { scroll: false })
    },
    [params, router],
  )

  // Default ad account: "all" only when every account shares a currency.
  const accounts = useMemo(() => data?.adAccounts ?? [], [data])
  const mixed = new Set(accounts.map((a) => a.currency).filter(Boolean)).size > 1
  const account =
    accountParam && (accountParam === 'all' || accounts.some((a) => a.adAccountId === accountParam))
      ? accountParam === 'all' && mixed
        ? (accounts[0]?.adAccountId ?? 'all')
        : accountParam
      : mixed
        ? (accounts[0]?.adAccountId ?? 'all')
        : 'all'

  const load = useCallback(async () => {
    const id = ++requestRef.current
    const { from, to } = presetRange(preset)
    const q = new URLSearchParams({ from, to, level, adAccount: account })
    if (campaign) q.set('campaignId', campaign)
    if (adset) q.set('adsetId', adset)
    try {
      const res = await fetch(`/api/meta/insights?${q}`, { cache: 'no-store' })
      const body = (await res.json().catch(() => ({}))) as AdsResponse & { error?: string }
      if (id !== requestRef.current) return
      if (!res.ok) throw new Error(body.error || t('loadFailed'))
      setData(body)
      setFailed(null)
    } catch (err) {
      if (id === requestRef.current) setFailed(err instanceof Error ? err.message : t('loadFailed'))
    }
  }, [preset, level, account, campaign, adset, t])

  useEffect(() => {
    void load()
  }, [load])

  const firstSyncPending = accounts.length > 0 && accounts.some((a) => !a.backfilledAt && !a.syncError)

  // While the first backfill runs (or after "Sync now"), check back regularly.
  useEffect(() => {
    if (!firstSyncPending && !syncing) return
    const timer = window.setInterval(() => void load(), POLL_SYNCING_MS)
    return () => window.clearInterval(timer)
  }, [firstSyncPending, syncing, load])

  const syncNow = async () => {
    setSyncing(true)
    try {
      const res = await fetch('/api/meta/insights/sync', { method: 'POST' })
      const body = (await res.json().catch(() => ({}))) as { error?: string }
      if (!res.ok) throw new Error(body.error || t('syncFailed'))
      toast.success(t('syncStarted'))
      window.setTimeout(() => setSyncing(false), 90_000)
    } catch (err) {
      setSyncing(false)
      toast.error(err instanceof Error ? err.message : t('syncFailed'))
    }
  }

  const onDrill = (row: AdsRow) => {
    if (level === 'campaign') setParams({ campaign: row.id, campaignName: row.name ?? row.id, adset: null, adsetName: null })
    else if (level === 'adset') setParams({ adset: row.id, adsetName: row.name ?? row.id })
  }

  // ---------------- states ----------------
  if (failed && !data) {
    return <ErrorState title={t('loadFailed')} description={failed} onRetry={() => void load()} />
  }
  if (data && data.connection === 'not_connected') {
    return (
      <EmptyState
        icon={Plug}
        title={t('notConnectedTitle')}
        description={t('notConnectedBody')}
        action={
          <Link href="/settings?tab=meta" className={buttonVariants({ size: 'sm' })}>
            {t('connectAction')}
          </Link>
        }
      />
    )
  }
  if (data && accounts.length === 0) {
    return (
      <EmptyState
        icon={ChartColumn}
        title={t('noAccountsTitle')}
        description={t('noAccountsBody')}
        action={
          <Link href="/settings?tab=meta" className={buttonVariants({ size: 'sm', variant: 'outline' })}>
            {t('pickAccountsAction')}
          </Link>
        }
      />
    )
  }

  const report = data?.report ?? null
  const scoped = account === 'all' ? accounts : accounts.filter((a) => a.adAccountId === account)
  const currency =
    report && report.currencies.length === 1
      ? report.currencies[0]
      : report && report.currencies.length === 0
        ? (scoped[0]?.currency ?? null)
        : null
  const errors = scoped.filter((a) => a.syncError)
  // The stalest healthy account is what "last synced" honestly means.
  const lastSynced = scoped
    .filter((a) => a.syncedAt && !a.syncError)
    .map((a) => a.syncedAt as string)
    .sort((a, b) => Date.parse(a) - Date.parse(b))
    .at(0)
  const attribution = report?.attribution ?? []
  const noData = report && report.totals.impressions === 0 && report.totals.spend === 0

  return (
    <div className="space-y-5">
      {/* Filters: one row above everything they affect. */}
      <div className="flex flex-wrap items-center gap-2">
        <SegmentedControl
          variant="chips"
          className="max-w-full flex-wrap"
          aria-label={t('rangeLabel')}
          value={String(preset)}
          onValueChange={(v) => setParams({ range: v })}
          options={ADS_PRESETS.map((d) => ({ value: String(d), label: t('range', { days: d }) }))}
        />
        {accounts.length > 1 ? (
          <Select value={account} onValueChange={(v) => v && setParams({ account: v, campaign: null, campaignName: null, adset: null, adsetName: null })}>
            <SelectTrigger className="w-60" aria-label={t('accountLabel')}>
              <SelectValue>
                {account === 'all' ? t('allAccounts') : (accounts.find((a) => a.adAccountId === account)?.name ?? account)}
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              {!mixed ? <SelectItem value="all">{t('allAccounts')}</SelectItem> : null}
              {accounts.map((a) => (
                <SelectItem key={a.adAccountId} value={a.adAccountId}>
                  {a.name ?? a.adAccountId}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : null}
        <div className="ml-auto flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
          {attribution.length ? (
            <span title={t('attribution.hint')}>
              {t('attribution.label', {
                value: attribution.map((a) => t(`attribution.${attributionKey(a)}`)).join(', '),
              })}
            </span>
          ) : null}
          {lastSynced ? (
            <span>{t('lastSynced', { time: format.relativeTime(new Date(lastSynced), now) })}</span>
          ) : null}
          {data?.canSync ? (
            <Button variant="outline" size="sm" onClick={() => void syncNow()} disabled={syncing}>
              {syncing ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : <RefreshCw className="size-3.5" aria-hidden />}
              {syncing ? t('syncing') : t('syncNow')}
            </Button>
          ) : null}
        </div>
      </div>

      {errors.length ? (
        <Alert>
          <AlertTriangle aria-hidden />
          <AlertTitle>{t('syncErrorTitle')}</AlertTitle>
          <AlertDescription>
            {errors.map((a) => (
              <span key={a.adAccountId} className="block">
                {a.name ?? a.adAccountId}:{' '}
                {a.syncError === 'not_connected' ? t('notConnectedBody') : tErr(`${a.syncError}` as 'unknown')}
              </span>
            ))}
          </AlertDescription>
        </Alert>
      ) : null}

      {firstSyncPending && noData ? (
        <Alert>
          <Loader2 className="animate-spin" aria-hidden />
          <AlertTitle>{t('firstSyncTitle')}</AlertTitle>
          <AlertDescription>{t('firstSyncBody')}</AlertDescription>
        </Alert>
      ) : null}

      {campaign ? (
        <nav aria-label={t('breadcrumb')} className="flex flex-wrap items-center gap-1 text-sm">
          <button
            type="button"
            className="text-primary hover:underline"
            onClick={() => setParams({ campaign: null, campaignName: null, adset: null, adsetName: null })}
          >
            {t('allCampaigns')}
          </button>
          <ChevronRight className="size-4 text-muted-foreground" aria-hidden />
          {adset ? (
            <>
              <button type="button" className="text-primary hover:underline" onClick={() => setParams({ adset: null, adsetName: null })}>
                {campaignName ?? campaign}
              </button>
              <ChevronRight className="size-4 text-muted-foreground" aria-hidden />
              <span className="font-medium text-foreground" aria-current="page">
                {adsetName ?? adset}
              </span>
            </>
          ) : (
            <span className="font-medium text-foreground" aria-current="page">
              {campaignName ?? campaign}
            </span>
          )}
        </nav>
      ) : null}

      {report && !currency ? (
        <p className="text-sm text-muted-foreground">{t('mixedCurrencyNote')}</p>
      ) : null}

      <AdsKpis report={report} currency={currency} days={preset} />

      {noData && !firstSyncPending ? (
        <EmptyState compact icon={ChartColumn} title={t('noDataTitle')} description={t('noDataBody')} />
      ) : (
        <>
          <AdsCharts report={report} currency={currency} />
          <AdsTable report={report} level={level} currency={currency} onDrill={onDrill} />
        </>
      )}
    </div>
  )
}
