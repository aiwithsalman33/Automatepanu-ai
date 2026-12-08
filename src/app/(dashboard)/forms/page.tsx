'use client'

import { useTranslations } from 'next-intl'

import { FormsList } from '@/components/forms/forms-list'
import { PageHeader } from '@/components/layout/page-header'

/** Forms built in the CRM, shared by public link. */
export default function FormsPage() {
  const t = useTranslations('Forms')
  return (
    <div className="space-y-5">
      <PageHeader description={t('subtitle')} />
      <FormsList />
    </div>
  )
}
