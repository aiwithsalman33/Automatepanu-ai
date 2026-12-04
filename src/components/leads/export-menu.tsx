'use client'

import { useState } from 'react'
import { useTranslations } from 'next-intl'
import { toast } from 'sonner'
import { Download, FileSpreadsheet, FileText, Loader2 } from 'lucide-react'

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

/** The file name the server chose, from Content-Disposition. */
export function fileNameFrom(disposition: string | null, fallback: string): string {
  const m = disposition ? /filename="?([^";]+)"?/i.exec(disposition) : null
  return m?.[1] ?? fallback
}

/**
 * Export menu on the Leads page: CSV or Excel, for the leads matching the
 * current filters, or only the selected ones when any are ticked.
 */
export function ExportMenu({
  queryString,
  selectedIds,
  size = 'sm',
}: {
  /** The Leads page filters, as sent to GET /api/leads. */
  queryString: string
  selectedIds: string[]
  size?: 'sm' | 'default'
}) {
  const t = useTranslations('Leads.export')
  const [busy, setBusy] = useState<Format | null>(null)
  const scope = selectedIds.length > 0 ? 'selected' : 'filtered'

  const download = async (format: Format) => {
    setBusy(format)
    try {
      const sp = new URLSearchParams(queryString)
      sp.set('format', format)
      if (selectedIds.length > 0) sp.set('ids', selectedIds.join(','))
      const res = await fetch(`/api/leads/export?${sp.toString()}`, { cache: 'no-store' })
      if (!res.ok) {
        const body = await res.json().catch(() => ({}))
        throw new Error(typeof body.error === 'string' ? body.error : '')
      }
      const blob = await res.blob()
      const rows = Number(res.headers.get('X-Export-Rows') ?? '0')
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = fileNameFrom(res.headers.get('Content-Disposition'), `leads.${format}`)
      document.body.appendChild(a)
      a.click()
      a.remove()
      setTimeout(() => URL.revokeObjectURL(url), 10_000)
      if (res.headers.get('X-Export-Truncated')) toast.warning(t('truncated', { count: rows }))
      else toast.success(t('done', { count: rows }))
    } catch (err) {
      toast.error(err instanceof Error && err.message ? err.message : t('failed'))
    } finally {
      setBusy(null)
    }
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button variant="outline" size={size} disabled={busy !== null} />}>
        {busy ? <Loader2 className="animate-spin" aria-hidden /> : <Download aria-hidden />}
        {scope === 'selected' ? t('buttonSelected', { count: selectedIds.length }) : t('button')}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-60">
        <DropdownMenuGroup>
          <DropdownMenuLabel>
            {scope === 'selected' ? t('scopeSelected', { count: selectedIds.length }) : t('scopeFiltered')}
          </DropdownMenuLabel>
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
