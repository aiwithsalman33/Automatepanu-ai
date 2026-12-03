'use client'

import { Check, CheckCheck, Clock, Minus, SkipForward, TriangleAlert } from 'lucide-react'
import { useTranslations } from 'next-intl'

import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import type { AutoMessageStatus } from '@/lib/meta/leads-query'
import { cn } from '@/lib/utils'

const ICON = {
  pending: Clock,
  sent: Check,
  delivered: CheckCheck,
  read: CheckCheck,
  failed: TriangleAlert,
  skipped: SkipForward,
} as const

const TONE: Record<AutoMessageStatus, string> = {
  pending: 'text-muted-foreground',
  sent: 'text-muted-foreground',
  delivered: 'text-muted-foreground',
  read: 'text-primary',
  failed: 'text-status-critical',
  skipped: 'text-status-warning',
}

/**
 * The automatic WhatsApp template's state as a small icon (WhatsApp-style
 * ticks), with the status, and the failure / skip reason, in a tooltip.
 * The status is also spelled out for screen readers.
 */
export function AutoMessageStatusIcon({ status, error }: { status: AutoMessageStatus | null; error: string | null }) {
  const t = useTranslations('Leads.autoMessage')
  if (!status) {
    return (
      <span className="inline-flex text-muted-foreground/60" title={t('none')}>
        <Minus className="size-4" aria-hidden />
        <span className="sr-only">{t('none')}</span>
      </span>
    )
  }
  const Icon = ICON[status]
  const label = error ? t('tooltipError', { status: t(status), error }) : t('tooltip', { status: t(status) })
  return (
    <Tooltip>
      <TooltipTrigger
        className={cn(
          'inline-flex size-6 items-center justify-center rounded-md focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
          TONE[status],
        )}
        aria-label={label}
      >
        <Icon className="size-4" aria-hidden />
      </TooltipTrigger>
      <TooltipContent className="max-w-xs">{label}</TooltipContent>
    </Tooltip>
  )
}
