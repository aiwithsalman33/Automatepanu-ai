'use client'

import { use } from 'react'

import { FormEditor } from '@/components/forms/editor/form-editor'

export default function EditFormPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params)
  return <FormEditor formId={id} />
}
