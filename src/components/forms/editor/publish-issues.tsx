'use client'

import { useTranslations } from 'next-intl'
import { CircleAlert } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { findField, type FormSchema, type PublishIssue } from '@/lib/forms/schema'

/** What stops a Publish, in plain words, naming the question each issue is about. */
export function PublishIssuesDialog({
  issues,
  schema,
  onClose,
}: {
  issues: PublishIssue[] | null
  schema: FormSchema
  onClose: () => void
}) {
  const t = useTranslations('Forms.publishIssues')
  const label = (fieldId: string) => findField(schema, fieldId)?.label?.trim() || t('untitled')
  return (
    <Dialog open={issues !== null} onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t('title')}</DialogTitle>
          <DialogDescription>{t('description')}</DialogDescription>
        </DialogHeader>
        <ul className="space-y-2">
          {(issues ?? []).map((issue, i) => (
            <li key={i} className="flex gap-2 text-sm">
              <CircleAlert className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden />
              <span>
                {'fieldId' in issue
                  ? t(issue.code, { field: label(issue.fieldId) })
                  : 'id' in issue
                    ? t(issue.code, { id: issue.id })
                    : t(issue.code)}
              </span>
            </li>
          ))}
        </ul>
        <DialogFooter>
          <Button onClick={onClose}>{t('ok')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
