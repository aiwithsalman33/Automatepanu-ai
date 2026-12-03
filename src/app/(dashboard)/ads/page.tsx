'use client'

import { Suspense } from 'react'
import { useTranslations } from 'next-intl'

import { AdsView } from '@/components/ads/ads-view'
import { PageHeader } from '@/components/layout/page-header'

/** Meta ad results (spend, leads, cost per lead) from the insights cache. */
export default function AdsPage() {
  const t = useTranslations('Ads')
  return (
    <div className="space-y-5">
      <PageHeader description={t('subtitle')} />
      <Suspense fallback={null}>
        <AdsView />
      </Suspense>
    </div>
  )
}
