'use client'

import { useTranslations } from 'next-intl'
import { Badge } from '@/components/ui/badge'
import type { FormStatus } from '@/lib/forms/forms-api'

const VARIANT = { draft: 'secondary', published: 'success', closed: 'warning' } as const

export function FormStatusBadge({ status }: { status: FormStatus }) {
  const t = useTranslations('Forms.status')
  return <Badge variant={VARIANT[status]}>{t(status)}</Badge>
}

/** Copy text, falling back to a hidden textarea where the Clipboard API is missing. */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    const el = document.createElement('textarea')
    el.value = text
    el.setAttribute('readonly', '')
    el.style.position = 'fixed'
    el.style.opacity = '0'
    document.body.appendChild(el)
    el.select()
    const ok = document.execCommand('copy')
    el.remove()
    return ok
  }
}

/** The app origin public links are built on (this page's own origin). */
export function appOrigin(): string {
  return typeof window === 'undefined' ? '' : window.location.origin
}
