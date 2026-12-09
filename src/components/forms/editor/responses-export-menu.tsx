'use client'

import { useState } from 'react'
import { useTranslations } from 'next-intl'
import { toast } from 'sonner'
import { Download, FileSpreadsheet, FileText, Loader2 } from 'lucide-react'

import { fileNameFrom } from '@/components/leads/export-menu'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'

type Format = 'csv' | 'xlsx'

/**
 * Download a form's responses as CSV or Excel: the ones matching the
 * table's filters, or only the ticked ones. Agents and up.
 */
export function ResponsesExportMenu({
  formId,
  queryString,
  selectedIds,
}: {
  formId: string
  /** The table's filters, as sent to GET /api/forms/:id/responses. */
  queryString: string
  selectedIds: string[]
}) {
  const t = useTranslations('Forms.responses.export')
  const [busy, setBusy] = useState<Format | null>(null)
  const selected = selectedIds.length > 0

  const download = async (format: Format) => {
    setBusy(format)
    try {
      const sp = new URLSearchParams(queryString)
      sp.set('format', format)
      if (selected) sp.set('ids', selectedIds.join(','))
      const res = await fetch(`/api/forms/${formId}/responses/export?${sp.toString()}`, { cache: 'no-store' })
      if (!res.ok) {
        const body = await res.json().catch(() => ({}))
        throw new Error(typeof body.error === 'string' ? body.error : '')
      }
      const blob = await res.blob()
      const rows = res.headers.get('X-Export-Rows')
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = fileNameFrom(res.headers.get('Content-Disposition'), `responses.${format}`)
      document.body.appendChild(a)
      a.click()
      a.remove()
      setTimeout(() => URL.revokeObjectURL(url), 10_000)
      toast.success(rows === null ? t('downloaded') : t('done', { count: Number(rows) }))
    } catch (err) {
      toast.error(err instanceof Error && err.message ? err.message : t('failed'))
    } finally {
      setBusy(null)
    }
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button variant="outline" size="sm" disabled={busy !== null} />}>
        {busy ? <Loader2 className="animate-spin" aria-hidden /> : <Download aria-hidden />}
        {selected ? t('buttonSelected', { count: selectedIds.length }) : t('button')}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64">
        <DropdownMenuGroup>
          <DropdownMenuLabel>{selected ? t('scopeSelected', { count: selectedIds.length }) : t('scopeFiltered')}</DropdownMenuLabel>
          <DropdownMenuItem onClick={() => void download('xlsx')}>
            <FileSpreadsheet aria-hidden /> {t('xlsx')}
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => void download('csv')}>
            <FileText aria-hidden /> {t('csv')}
          </DropdownMenuItem>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
