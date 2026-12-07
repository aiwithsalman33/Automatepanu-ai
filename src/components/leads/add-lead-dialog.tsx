'use client'

import { useState } from 'react'
import { useTranslations } from 'next-intl'
import { toast } from 'sonner'
import { Loader2 } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import type { LeadStatus } from '@/lib/meta/leads-query'
import { LeadStatusSelect } from './lead-status'
import { EMPTY_TAG_SELECTION, TagPicker, type PickerTag, type TagSelection } from './tag-picker'

const UNASSIGNED = '__none__'
const EMPTY = { fullName: '', phone: '', email: '', city: '', company: '', notes: '' }

/**
 * Add a lead by hand (a call, a walk-in). The server links it to a contact
 * by phone, then email, and creates one when there's a phone number.
 */
export function AddLeadDialog({
  open,
  onOpenChange,
  members,
  tags,
  canCreateTags,
  autoAssign = false,
  onAdded,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  members: { userId: string; name: string | null }[]
  tags: PickerTag[]
  canCreateTags: boolean
  /** Settings → Auto-assign is on for leads: leaving this empty picks the next teammate. */
  autoAssign?: boolean
  onAdded: (leadId: string) => void
}) {
  const t = useTranslations('Leads.add')
  const [form, setForm] = useState(EMPTY)
  const [status, setStatus] = useState<LeadStatus>('new')
  const [assignedTo, setAssignedTo] = useState<string | null>(null)
  const [tagSel, setTagSel] = useState<TagSelection>(EMPTY_TAG_SELECTION)
  const [saving, setSaving] = useState(false)

  const set = (key: keyof typeof EMPTY) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
    setForm((f) => ({ ...f, [key]: e.target.value }))

  const reset = () => {
    setForm(EMPTY)
    setStatus('new')
    setAssignedTo(null)
    setTagSel(EMPTY_TAG_SELECTION)
  }

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!form.fullName.trim() && !form.phone.trim() && !form.email.trim()) {
      toast.error(t('needsContact'))
      return
    }
    setSaving(true)
    try {
      const res = await fetch('/api/leads', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...form, status, assignedTo, tagIds: tagSel.tagIds, newTags: tagSel.newTags }),
      })
      const body = (await res.json().catch(() => ({}))) as { leadId?: string; error?: string; tagsSkipped?: boolean }
      if (!res.ok || !body.leadId) throw new Error(body.error || t('failed'))
      toast.success(t('added'))
      if (body.tagsSkipped) toast.info(t('tagsSkipped'))
      reset()
      onOpenChange(false)
      onAdded(body.leadId)
    } catch (err) {
      toast.error(err instanceof Error && err.message ? err.message : t('failed'))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!saving) onOpenChange(next)
      }}
    >
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
        <form onSubmit={submit} className="space-y-4">
          <DialogHeader>
            <DialogTitle>{t('title')}</DialogTitle>
            <DialogDescription>{t('description')}</DialogDescription>
          </DialogHeader>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5 sm:col-span-2">
              <Label htmlFor="lead-name">{t('name')}</Label>
              <Input id="lead-name" value={form.fullName} onChange={set('fullName')} maxLength={120} autoFocus />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="lead-phone">{t('phone')}</Label>
              <Input
                id="lead-phone"
                type="tel"
                inputMode="tel"
                value={form.phone}
                onChange={set('phone')}
                maxLength={32}
                aria-describedby="lead-phone-hint"
              />
              <p id="lead-phone-hint" className="text-xs text-muted-foreground">
                {t('phoneHint')}
              </p>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="lead-email">{t('email')}</Label>
              <Input id="lead-email" type="email" value={form.email} onChange={set('email')} maxLength={254} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="lead-city">{t('city')}</Label>
              <Input id="lead-city" value={form.city} onChange={set('city')} maxLength={120} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="lead-company">{t('company')}</Label>
              <Input id="lead-company" value={form.company} onChange={set('company')} maxLength={120} />
            </div>
            <div className="space-y-1.5">
              <span className="text-sm font-medium">{t('status')}</span>
              <LeadStatusSelect value={status} label={t('status')} onChange={setStatus} />
            </div>
            <div className="space-y-1.5">
              <span className="text-sm font-medium">{t('assign')}</span>
              <Select value={assignedTo ?? UNASSIGNED} onValueChange={(v) => setAssignedTo(!v || v === UNASSIGNED ? null : v)}>
                <SelectTrigger aria-label={t('assign')}>
                  <SelectValue>
                    {assignedTo ? (members.find((m) => m.userId === assignedTo)?.name ?? '—') : autoAssign ? t('autoAssign') : t('unassigned')}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={UNASSIGNED}>{autoAssign ? t('autoAssign') : t('unassigned')}</SelectItem>
                  {members.map((m) => (
                    <SelectItem key={m.userId} value={m.userId}>
                      {m.name ?? m.userId}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5 sm:col-span-2">
              <span className="text-sm font-medium">{t('tags')}</span>
              <TagPicker tags={tags} value={tagSel} onChange={setTagSel} canCreate={canCreateTags} />
            </div>
            <div className="space-y-1.5 sm:col-span-2">
              <Label htmlFor="lead-notes">{t('notes')}</Label>
              <Textarea id="lead-notes" value={form.notes} onChange={set('notes')} maxLength={2000} rows={3} />
            </div>
          </div>

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>
              {t('cancel')}
            </Button>
            <Button type="submit" disabled={saving}>
              {saving ? <Loader2 className="animate-spin" aria-hidden /> : null}
              {t('save')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
