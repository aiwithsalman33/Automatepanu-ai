'use client'

import { use } from 'react'

import { FormEditor } from '@/components/forms/editor/form-editor'

export default function EditFormPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>
  searchParams: Promise<{ tab?: string | string[] }>
}) {
  const { id } = use(params)
  const { tab } = use(searchParams)
  return <FormEditor formId={id} initialTab={typeof tab === 'string' ? tab : null} />
}
