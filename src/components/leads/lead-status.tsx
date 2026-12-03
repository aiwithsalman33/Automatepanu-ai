'use client'

import { useTranslations } from 'next-intl'

import { Badge } from '@/components/ui/badge'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { LEAD_STATUSES, type LeadStatus } from '@/lib/meta/leads-query'

const VARIANT: Record<LeadStatus, 'soft' | 'secondary' | 'success' | 'outline' | 'danger'> = {
  new: 'soft',
  contacted: 'secondary',
  qualified: 'success',
  converted: 'success',
  unqualified: 'outline',
  lost: 'danger',
}

export function LeadStatusBadge({ status }: { status: LeadStatus }) {
  const t = useTranslations('Leads.status')
  return <Badge variant={VARIANT[status] ?? 'outline'}>{t(status)}</Badge>
}

export function LeadStatusSelect({
  value,
  onChange,
  disabled,
  placeholder,
  className,
  label,
}: {
  value: LeadStatus | null
  onChange: (s: LeadStatus) => void
  disabled?: boolean
  placeholder?: string
  className?: string
  label: string
}) {
  const t = useTranslations('Leads.status')
  return (
    <Select value={value ?? ''} onValueChange={(v) => v && onChange(v as LeadStatus)} disabled={disabled}>
      <SelectTrigger className={className} aria-label={label}>
        <SelectValue>{value ? t(value) : (placeholder ?? label)}</SelectValue>
      </SelectTrigger>
      <SelectContent>
        {LEAD_STATUSES.map((s) => (
          <SelectItem key={s} value={s}>
            {t(s)}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}
