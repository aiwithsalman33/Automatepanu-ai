'use client'

import { useTranslations } from 'next-intl'
import { Inbox } from 'lucide-react'

import { EmptyState } from '@/components/ui/empty-state'
import type { FormView } from '@/lib/forms/forms-api'

/**
 * The Responses tab. Until responses can be browsed here (summary,
 * table, export), it shows how many have come in.
 */
export function ResponsesTab({ form }: { form: FormView }) {
  const t = useTranslations('Forms.responses')
  return (
    <EmptyState
      icon={Inbox}
      title={form.response_count ? t('count', { count: form.response_count }) : t('emptyTitle')}
      description={form.status === 'draft' ? t('emptyDraft') : t('emptyDescription')}
    />
  )
}
