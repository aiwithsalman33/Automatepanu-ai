'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { useTranslations } from 'next-intl'
import { toast } from 'sonner'
import { CalendarCheck, CalendarDays, FilePlus2, Loader2, Mail, MessageSquareHeart, Target } from 'lucide-react'

import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { cn } from '@/lib/utils'
import { buildTemplate, FORM_TEMPLATES, type FormTemplateId } from '@/lib/forms/templates'

const ICONS: Record<FormTemplateId, typeof FilePlus2> = {
  blank: FilePlus2,
  contact: Mail,
  enquiry: Target,
  event: CalendarDays,
  feedback: MessageSquareHeart,
  appointment: CalendarCheck,
}

/** "New form": start blank or from one of the templates, then open the editor. */
export function NewFormDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const t = useTranslations('Forms.new')
  const tTpl = useTranslations('Forms.templates')
  const router = useRouter()
  const [busy, setBusy] = useState<FormTemplateId | null>(null)

  const create = async (id: FormTemplateId) => {
    setBusy(id)
    try {
      const tpl = buildTemplate(id, (key) => tTpl(key))
      const res = await fetch('/api/forms', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(tpl),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(typeof body.error === 'string' ? body.error : '')
      onOpenChange(false)
      router.push(`/forms/${body.id}/edit`)
    } catch (err) {
      toast.error(err instanceof Error && err.message ? err.message : t('failed'))
      setBusy(null)
    }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !busy && onOpenChange(o)}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{t('title')}</DialogTitle>
          <DialogDescription>{t('description')}</DialogDescription>
        </DialogHeader>
        <div className="grid gap-3 sm:grid-cols-2">
          {FORM_TEMPLATES.map((id) => {
            const Icon = ICONS[id]
            return (
              <button
                key={id}
                type="button"
                disabled={busy !== null}
                onClick={() => void create(id)}
                className={cn(
                  'flex items-start gap-3 rounded-xl border border-border p-4 text-start transition-colors hover:border-primary/50 hover:bg-muted/40 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none disabled:opacity-60',
                  id === 'blank' && 'border-dashed',
                )}
              >
                <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary-soft text-primary-soft-foreground">
                  {busy === id ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <Icon className="size-4" aria-hidden />}
                </span>
                <span className="min-w-0">
                  <span className="block text-sm font-medium text-foreground">{t(`kinds.${id}.name`)}</span>
                  <span className="mt-0.5 block text-xs text-muted-foreground">{t(`kinds.${id}.hint`)}</span>
                </span>
              </button>
            )
          })}
        </div>
      </DialogContent>
    </Dialog>
  )
}
