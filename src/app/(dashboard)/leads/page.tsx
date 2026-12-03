'use client'

import { Suspense } from 'react'
import { useTranslations } from 'next-intl'

import { LeadsView } from '@/components/leads/leads-view'
import { PageHeader } from '@/components/layout/page-header'

/** Leads captured from Meta Lead Ads forms. */
export default function LeadsPage() {
  const t = useTranslations('Leads')
  return (
    <div className="space-y-5">
      <PageHeader description={t('subtitle')} />
      <Suspense fallback={null}>
        <LeadsView />
      </Suspense>
    </div>
  )
}
