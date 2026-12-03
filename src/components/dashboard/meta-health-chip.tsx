'use client'

import Link from 'next/link'
import { useTranslations } from 'next-intl'

import { cn } from '@/lib/utils'
import { useMetaHealth } from './use-meta-health'

const DOT_CLASS = {
  healthy: 'bg-status-good',
  needs_attention: 'bg-status-warning',
  broken: 'bg-status-critical',
  unavailable: 'bg-muted-foreground/60',
} as const

/**
 * "Meta Ads · Healthy" chip next to the WhatsApp one. Hidden until the
 * workspace connects Meta, so it never nags teams that don't run ads.
 */
export function MetaHealthChip() {
  const t = useTranslations('Dashboard.overview.metaHealth')
  const health = useMetaHealth()
  if (!health || health.state === 'not_connected') return null

  return (
    <Link
      href="/settings?tab=meta"
      title={t('title')}
      className="inline-flex h-8 max-w-full items-center gap-2 rounded-lg border border-border bg-card px-2.5 text-xs text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
    >
      <span className={cn('size-2 shrink-0 rounded-full', DOT_CLASS[health.state])} aria-hidden />
      <span className="truncate">
        {t('label')} · {t(`state.${health.state}`)}
      </span>
    </Link>
  )
}
