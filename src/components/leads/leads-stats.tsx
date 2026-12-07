'use client'

import { useEffect, useState } from 'react'
import { CalendarClock, CircleDot, MessageCircleReply, Users } from 'lucide-react'
import { useFormatter, useTranslations } from 'next-intl'

import { StatStrip } from '@/components/ui/stat-strip'

interface Summary {
  last7: number
  newCount: number
  replied7: number
}

/**
 * Summary cards above the leads list: total leads (the tab count), new in
 * the last 7 days, still marked New, and how many of this week's leads
 * replied on WhatsApp. Reads the same /api/leads/summary as the Home card
 * (all leads in the account, Meta and added by hand).
 */
export function LeadsStats({ total }: { total: number | null }) {
  const t = useTranslations('Leads.stats')
  const format = useFormatter()
  const [summary, setSummary] = useState<Summary | null>(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    let cancelled = false
    const tz = encodeURIComponent(Intl.DateTimeFormat().resolvedOptions().timeZone)
    fetch(`/api/leads/summary?tz=${tz}`, { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((s: Summary) => !cancelled && setSummary(s))
      .catch(() => !cancelled && setFailed(true))
    return () => {
      cancelled = true
    }
  }, [])

  // Without the summary there is nothing useful to show beyond the tabs.
  if (failed) return null

  return (
    <StatStrip
      items={
        summary && total != null
          ? [
              { key: 'total', label: t('total'), value: format.number(total), icon: Users, tone: 'indigo' },
              { key: 'last7', label: t('last7'), value: format.number(summary.last7), icon: CalendarClock, tone: 'sky' },
              { key: 'new', label: t('stillNew'), value: format.number(summary.newCount), icon: CircleDot, tone: 'amber' },
              {
                key: 'replied',
                label: t('replied'),
                value:
                  summary.last7 > 0
                    ? format.number(summary.replied7 / summary.last7, { style: 'percent', maximumFractionDigits: 0 })
                    : '—',
                icon: MessageCircleReply,
                tone: 'emerald',
              },
            ]
          : null
      }
    />
  )
}
