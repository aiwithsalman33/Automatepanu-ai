'use client'

import { Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import { useTranslations } from 'next-intl'

import { createClient } from '@/lib/data/client';
import { useAuth } from '@/hooks/use-auth'
import { useRealtime } from '@/hooks/use-realtime'
import { ErrorState } from '@/components/ui/error-state'
import { loadActivity } from '@/lib/dashboard/queries'
import type { ActivityItem } from '@/lib/dashboard/types'
import {
  browserTimeZone,
  loadOverview,
  needsSetup,
  parseOverviewRange,
  type DashboardOverview,
  type OverviewRange,
} from '@/lib/dashboard/overview'

import { ActivityFeed } from '@/components/dashboard/activity-feed'
import { AttentionRow } from '@/components/dashboard/attention-row'
import { CampaignsCard } from '@/components/dashboard/campaigns-card'
import { KpiRow } from '@/components/dashboard/kpi-row'
import { LeadsCard } from '@/components/dashboard/leads-card'
import { MessageVolumeCard } from '@/components/dashboard/message-volume-card'
import { OverviewHeader } from '@/components/dashboard/overview-header'
import { PipelineCard } from '@/components/dashboard/pipeline-card'
import { ReplyQueueCard } from '@/components/dashboard/reply-queue-card'
import { SetupBar, SetupChecklist } from '@/components/dashboard/setup-checklist'
import { TeamCard } from '@/components/dashboard/team-card'
import { QuickActionsCard } from '@/components/dashboard/quick-actions-card'
import { SectionHeading } from '@/components/ui/section-heading'

const POLL_MS = 60_000
const REALTIME_DEBOUNCE_MS = 2_000

export default function DashboardPage() {
  return (
    <Suspense fallback={null}>
      <DashboardPageInner />
    </Suspense>
  )
}

function DashboardPageInner() {
  const t = useTranslations('Dashboard.overview')
  const router = useRouter()
  const searchParams = useSearchParams()
  const range = parseOverviewRange(searchParams.get('range'))
  const { defaultCurrency } = useAuth()

  const [overview, setOverview] = useState<DashboardOverview | null>(null)
  const [failed, setFailed] = useState(false)
  const [activity, setActivity] = useState<ActivityItem[] | null>(null)
  const [activityLoading, setActivityLoading] = useState(true)
  const [now, setNow] = useState(() => Date.now())
  const requestRef = useRef(0)
  const debounceRef = useRef<number | null>(null)

  const refresh = useCallback((days: OverviewRange) => {
    const request = ++requestRef.current
    loadOverview(createClient(), days, browserTimeZone())
      .then((data) => {
        if (request !== requestRef.current) return
        setOverview(data)
        setFailed(false)
        setNow(Date.now())
      })
      .catch((err) => {
        if (request !== requestRef.current) return
        console.error('[dashboard] overview failed:', err)
        setFailed(true)
      })
  }, [])

  useEffect(() => {
    refresh(range)
  }, [range, refresh])

  useEffect(() => {
    loadActivity(createClient(), 50)
      .then(setActivity)
      .catch((err) => console.error('[dashboard] activity failed:', err))
      .finally(() => setActivityLoading(false))
  }, [])

  useEffect(() => {
    const tick = window.setInterval(() => {
      setNow(Date.now())
      if (document.visibilityState === 'visible') refresh(range)
    }, POLL_MS)
    return () => window.clearInterval(tick)
  }, [range, refresh])

  useEffect(
    () => () => {
      if (debounceRef.current) window.clearTimeout(debounceRef.current)
    },
    [],
  )

  const scheduleRefresh = useCallback(() => {
    if (debounceRef.current) window.clearTimeout(debounceRef.current)
    debounceRef.current = window.setTimeout(() => refresh(range), REALTIME_DEBOUNCE_MS)
  }, [range, refresh])

  useRealtime({
    channelName: 'dashboard-overview',
    onMessageEvent: scheduleRefresh,
    onConversationEvent: scheduleRefresh,
  })

  const handleRangeChange = useCallback(
    (next: OverviewRange) => {
      const params = new URLSearchParams(searchParams.toString())
      params.set('range', String(next))
      setFailed(false)
      router.replace(`/dashboard?${params.toString()}`, { scroll: false })
    },
    [router, searchParams],
  )

  const data = overview?.days === range ? overview : null

  // A one-person workspace has nothing to compare, so the Team card
  // only shows once there is a teammate.
  const showTeam = (data?.replies.team.length ?? 0) > 1

  if (failed && !data) {
    return (
      <ErrorState title={t('loadFailed')} onRetry={() => refresh(range)} />
    )
  }

  // Header, setup bar and the attention strip (only when something
  // needs acting on), then three labelled sections: performance (the KPI
  // panel), conversations (volume beside the reply queue), pipeline
  // (leads, deals, campaigns) and workspace (activity beside quick
  // actions and, once there is a teammate, the team table).
  return (
    <div className="space-y-5">
      <OverviewHeader
        data={data}
        now={now}
        range={range}
        onRangeChange={handleRangeChange}
      />

      {data && needsSetup(data.setup) ? (
        // First run (no conversations yet): the full checklist instead
        // of an empty dashboard.
        <SetupChecklist setup={data.setup} />
      ) : (
        <>
          {data ? <SetupBar setup={data.setup} /> : null}
          <AttentionRow data={data} now={now} />

          <section
            aria-labelledby="home-performance"
            className="overflow-hidden rounded-xl bg-card shadow-card ring-1 ring-border"
          >
            <SectionHeading
              id="home-performance"
              eyebrow={t('sections.performance.eyebrow')}
              title={t('sections.performance.title')}
              hint={t('sections.performance.hint')}
              className="mb-0 border-b border-border px-5 py-4"
            />
            <KpiRow data={data} currency={defaultCurrency} bare />
          </section>

          <section aria-labelledby="home-conversations" className="pt-2">
            <SectionHeading
              id="home-conversations"
              eyebrow={t('sections.conversations.eyebrow')}
              title={t('sections.conversations.title')}
            />
            <div className="grid grid-cols-1 gap-5 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
              <MessageVolumeCard data={data} />
              <ReplyQueueCard data={data} now={now} />
            </div>
          </section>

          <section aria-labelledby="home-pipeline" className="pt-2">
            <SectionHeading
              id="home-pipeline"
              eyebrow={t('sections.pipeline.eyebrow')}
              title={t('sections.pipeline.title')}
            />
            {/* Leads hides itself for workspaces without Meta leads; the
                remaining cards then share the row. */}
            <div className="grid grid-cols-1 gap-5 md:grid-cols-2 xl:grid-flow-col xl:auto-cols-fr xl:grid-cols-none">
              <LeadsCard />
              <PipelineCard data={data} currency={defaultCurrency} />
              <CampaignsCard data={data} compact />
            </div>
          </section>

          <section aria-labelledby="home-workspace" className="pt-2">
            <SectionHeading
              id="home-workspace"
              eyebrow={t('sections.workspace.eyebrow')}
              title={t('sections.workspace.title')}
            />
            <div className="grid grid-cols-1 items-start gap-5 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
              <ActivityFeed items={activity} loading={activityLoading} />
              <div className="flex min-w-0 flex-col gap-5 *:data-[slot=card]:h-auto">
                <QuickActionsCard />
                {showTeam ? <TeamCard data={data} now={now} /> : null}
              </div>
            </div>
          </section>
        </>
      )}
    </div>
  )
}
