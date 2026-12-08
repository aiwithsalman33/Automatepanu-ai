'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { useTranslations } from 'next-intl'
import { toast } from 'sonner'
import { ArrowLeft, CircleAlert, Cloud, CloudOff, Loader2, Rocket, Share2 } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { ErrorState } from '@/components/ui/error-state'
import { Skeleton } from '@/components/ui/skeleton'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { formOpenState, type FormStatus, type FormView } from '@/lib/forms/forms-api'
import { publishIssues, type PublishIssue } from '@/lib/forms/schema'
import { cn } from '@/lib/utils'
import { FormStatusBadge } from '../form-status'
import { PublishIssuesDialog } from './publish-issues'
import { QuestionsTab } from './questions-tab'
import { ResponsesTab } from './responses-tab'
import { SettingsTab } from './settings-tab'
import { ShareDialog } from './share-dialog'
import { useFormDraft, type SaveState } from './use-form-draft'

export interface EditorOptions {
  customFields: { id: string; name: string }[]
  tags: { id: string; name: string; color: string | null }[]
  members: { userId: string; name: string | null; role: string }[]
}

interface FormResponse extends EditorOptions {
  form: FormView
  canEdit: boolean
  canExport: boolean
}

type Tab = 'questions' | 'responses' | 'settings'

function SaveIndicator({ state, error }: { state: SaveState; error: string | null }) {
  const t = useTranslations('Forms.editor.save')
  const Icon = state === 'saving' ? Loader2 : state === 'error' ? CloudOff : Cloud
  return (
    <span
      className={cn('inline-flex items-center gap-1.5 text-xs', state === 'error' ? 'text-destructive' : 'text-muted-foreground')}
      role="status"
      aria-live="polite"
      title={state === 'error' && error ? error : undefined}
    >
      <Icon className={cn('size-3.5', state === 'saving' && 'animate-spin')} aria-hidden />
      {t(state)}
    </span>
  )
}

/** /forms/:id/edit — Questions · Responses · Settings, like Google Forms. */
export function FormEditor({ formId, initialTab }: { formId: string; initialTab?: string | null }) {
  const t = useTranslations('Forms.editor')
  const [data, setData] = useState<FormResponse | null>(null)
  const [failed, setFailed] = useState<'notFound' | 'error' | null>(null)
  const [tab, setTab] = useState<Tab>(initialTab === 'responses' || initialTab === 'settings' ? initialTab : 'questions')
  const [shareOpen, setShareOpen] = useState(false)
  const [publishing, setPublishing] = useState(false)
  const [issues, setIssues] = useState<PublishIssue[] | null>(null)

  const load = useCallback(async () => {
    setFailed(null)
    try {
      const res = await fetch(`/api/forms/${formId}`, { cache: 'no-store' })
      if (res.status === 404) return setFailed('notFound')
      if (!res.ok) throw new Error()
      const body = (await res.json()) as FormResponse
      setData(body)
      // People who can't edit come for the answers.
      if (!body.canEdit) setTab('responses')
    } catch {
      setFailed('error')
    }
  }, [formId])

  useEffect(() => {
    void load()
  }, [load])

  const onSaved = useCallback((form: FormView) => {
    setData((d) => (d ? { ...d, form } : d))
  }, [])
  const { draft, update, state, error, saveNow } = useFormDraft(formId, data?.form ?? null, onSaved)

  const publish = async () => {
    if (!draft || !data) return
    const local = publishIssues(draft.schema, draft.settings)
    if (local.length) return setIssues(local)
    setPublishing(true)
    try {
      if (!(await saveNow())) throw new Error(t('saveFirst'))
      const res = await fetch(`/api/forms/${formId}/publish`, { method: 'POST', headers: { 'Content-Type': 'application/json' } })
      const body = await res.json().catch(() => ({}))
      if (res.status === 422 && Array.isArray(body.issues)) return setIssues(body.issues)
      if (!res.ok) throw new Error(typeof body.error === 'string' ? body.error : '')
      setData((d) => (d ? { ...d, form: body.form } : d))
      toast.success(data.form.version === 0 ? t('publishedFirst') : t('published'))
      if (data.form.version === 0) setShareOpen(true)
    } catch (err) {
      toast.error(err instanceof Error && err.message ? err.message : t('publishFailed'))
    } finally {
      setPublishing(false)
    }
  }

  if (failed === 'notFound') {
    return <ErrorState title={t('notFound')} />
  }
  if (failed) return <ErrorState title={t('loadFailed')} onRetry={() => void load()} />
  if (!data || !draft) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-10 w-72" />
        <Skeleton className="h-96 w-full" />
      </div>
    )
  }

  const form = data.form
  const canEdit = data.canEdit
  const live = formOpenState({ status: form.status, response_count: form.response_count, settings: draft.settings })
  // The server compares draft and published on every save; this is fresh as of the last one.
  const unpublished = state === 'saved' ? form.has_unpublished_changes : true

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2">
          <Link
            href="/forms"
            className="inline-flex size-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground"
            aria-label={t('back')}
          >
            <ArrowLeft className="size-4" aria-hidden />
          </Link>
          <h2 className="truncate text-h3 text-foreground">{draft.title}</h2>
          <FormStatusBadge status={form.status as FormStatus} />
          {canEdit ? <SaveIndicator state={state} error={error} /> : null}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {form.status !== 'draft' && live !== 'open' ? (
            <span className="inline-flex items-center gap-1 text-xs text-status-warning">
              <CircleAlert className="size-3.5" aria-hidden /> {t(`notTaking.${live}`)}
            </span>
          ) : null}
          {form.status !== 'draft' ? (
            <Button variant="outline" onClick={() => setShareOpen(true)}>
              <Share2 aria-hidden /> {t('share')}
            </Button>
          ) : null}
          {canEdit ? (
            <Button onClick={() => void publish()} disabled={publishing || (form.version > 0 && !unpublished)}>
              {publishing ? <Loader2 className="animate-spin" aria-hidden /> : <Rocket aria-hidden />}
              {form.version === 0 ? t('publish') : unpublished ? t('publishChanges') : t('upToDate')}
            </Button>
          ) : null}
        </div>
      </div>

      {canEdit && form.version > 0 && unpublished ? (
        <p className="rounded-lg bg-status-warning-bg px-3 py-2 text-sm text-status-warning">{t('unpublishedNote')}</p>
      ) : null}

      <Tabs value={tab} onValueChange={(v) => setTab(v as Tab)}>
        <TabsList>
          <TabsTrigger value="questions">{t('tabs.questions')}</TabsTrigger>
          <TabsTrigger value="responses">
            {t('tabs.responses')}
            {form.response_count ? <span className="ms-1 tabular-nums text-muted-foreground">{form.response_count}</span> : null}
          </TabsTrigger>
          {canEdit ? <TabsTrigger value="settings">{t('tabs.settings')}</TabsTrigger> : null}
        </TabsList>
        <TabsContent value="questions" className="pt-4">
          <QuestionsTab draft={draft} update={update} published={form.published_schema} readOnly={!canEdit} options={data} />
        </TabsContent>
        <TabsContent value="responses" className="pt-4">
          <ResponsesTab form={form} />
        </TabsContent>
        {canEdit ? (
          <TabsContent value="settings" className="pt-4">
            <SettingsTab draft={draft} update={update} options={data} />
          </TabsContent>
        ) : null}
      </Tabs>

      {form.status !== 'draft' ? (
        <ShareDialog open={shareOpen} onOpenChange={setShareOpen} publicId={form.public_id} title={draft.title} />
      ) : null}
      <PublishIssuesDialog issues={issues} schema={draft.schema} onClose={() => setIssues(null)} />
    </div>
  )
}
