'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useFormatter, useNow, useTranslations } from 'next-intl'
import { toast } from 'sonner'
import { ClipboardList, Copy, Link2, Lock, LockOpen, MoreHorizontal, Pencil, Plus, Search, Trash2 } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { EmptyState } from '@/components/ui/empty-state'
import { ErrorState } from '@/components/ui/error-state'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { publicFormUrl, type FormListRow, type FormStatus } from '@/lib/forms/forms-api'
import { cn } from '@/lib/utils'
import { appOrigin, copyText, FormStatusBadge } from './form-status'
import { NewFormDialog } from './new-form-dialog'

type ListItem = FormListRow & { created_by_name: string | null }
interface ListResponse {
  forms: ListItem[]
  canEdit: boolean
  canExport: boolean
}

const FILTERS = ['all', 'draft', 'published', 'closed'] as const
type Filter = (typeof FILTERS)[number]

/** The Forms page: every form of the workspace, with quick actions. */
export function FormsList() {
  const t = useTranslations('Forms')
  const format = useFormatter()
  const now = useNow({ updateInterval: 60_000 })
  const router = useRouter()
  const [data, setData] = useState<ListResponse | null>(null)
  const [failed, setFailed] = useState(false)
  const [filter, setFilter] = useState<Filter>('all')
  const [search, setSearch] = useState('')
  const [q, setQ] = useState('')
  const [newOpen, setNewOpen] = useState(false)
  const [deleting, setDeleting] = useState<ListItem | null>(null)
  const [busy, setBusy] = useState(false)
  const req = useRef(0)

  useEffect(() => {
    const h = setTimeout(() => setQ(search.trim()), 300)
    return () => clearTimeout(h)
  }, [search])

  const load = useCallback(async () => {
    const mine = ++req.current
    setFailed(false)
    try {
      const sp = new URLSearchParams()
      if (filter !== 'all') sp.set('status', filter)
      if (q) sp.set('q', q)
      const res = await fetch(`/api/forms?${sp.toString()}`, { cache: 'no-store' })
      if (!res.ok) throw new Error()
      const body = (await res.json()) as ListResponse
      if (mine === req.current) setData(body)
    } catch {
      if (mine === req.current) setFailed(true)
    }
  }, [filter, q])

  useEffect(() => {
    void load()
  }, [load])

  const act = async (path: string, init: RequestInit, done: string) => {
    setBusy(true)
    try {
      const res = await fetch(path, { ...init, headers: { 'Content-Type': 'application/json' } })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(typeof body.error === 'string' ? body.error : '')
      toast.success(done)
      return body
    } catch (err) {
      toast.error(err instanceof Error && err.message ? err.message : t('actionFailed'))
      return null
    } finally {
      setBusy(false)
    }
  }

  const copyLink = async (f: ListItem) => {
    const ok = await copyText(publicFormUrl(appOrigin(), f.public_id))
    if (ok) toast.success(t('linkCopied'))
    else toast.error(t('actionFailed'))
  }

  const duplicate = async (f: ListItem) => {
    const body = await act(`/api/forms/${f.id}/duplicate`, { method: 'POST' }, t('duplicated'))
    if (body?.id) router.push(`/forms/${body.id}/edit`)
  }

  const setStatus = async (f: ListItem, action: 'close' | 'reopen') => {
    if (await act(`/api/forms/${f.id}/status`, { method: 'POST', body: JSON.stringify({ action }) }, t(action === 'close' ? 'closed' : 'reopened'))) {
      void load()
    }
  }

  const remove = async () => {
    if (!deleting) return
    const body = await act(`/api/forms/${deleting.id}`, { method: 'DELETE' }, t('deleted'))
    if (body) {
      setDeleting(null)
      void load()
    }
  }

  const canEdit = data?.canEdit ?? false
  const forms = data?.forms ?? []
  const filtered = filter !== 'all' || q !== ''

  const actions = (f: ListItem) => (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={<Button variant="ghost" size="icon-sm" aria-label={t('actions', { title: f.title })} disabled={busy} />}
      >
        <MoreHorizontal aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-48">
        <DropdownMenuItem onClick={() => router.push(`/forms/${f.id}/edit`)}>
          <Pencil aria-hidden /> {canEdit ? t('edit') : t('open')}
        </DropdownMenuItem>
        {f.status !== 'draft' ? (
          <DropdownMenuItem onClick={() => void copyLink(f)}>
            <Link2 aria-hidden /> {t('copyLink')}
          </DropdownMenuItem>
        ) : null}
        {canEdit ? (
          <>
            <DropdownMenuItem onClick={() => void duplicate(f)}>
              <Copy aria-hidden /> {t('duplicate')}
            </DropdownMenuItem>
            {f.status === 'published' ? (
              <DropdownMenuItem onClick={() => void setStatus(f, 'close')}>
                <Lock aria-hidden /> {t('close')}
              </DropdownMenuItem>
            ) : null}
            {f.status === 'closed' ? (
              <DropdownMenuItem onClick={() => void setStatus(f, 'reopen')}>
                <LockOpen aria-hidden /> {t('reopen')}
              </DropdownMenuItem>
            ) : null}
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive" onClick={() => setDeleting(f)}>
              <Trash2 aria-hidden /> {t('delete')}
            </DropdownMenuItem>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  )

  const when = (iso: string | null) => (iso ? format.relativeTime(new Date(iso), now) : '—')

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Tabs value={filter} onValueChange={(v) => setFilter(v as Filter)}>
          <TabsList>
            {FILTERS.map((f) => (
              <TabsTrigger key={f} value={f}>
                {f === 'all' ? t('filters.all') : t(`status.${f}`)}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
        <div className="flex flex-1 items-center justify-end gap-2">
          <div className="relative w-full max-w-xs">
            <Search className="pointer-events-none absolute start-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={t('filters.search')}
              aria-label={t('filters.search')}
              className="ps-8"
            />
          </div>
          {canEdit ? (
            <Button onClick={() => setNewOpen(true)}>
              <Plus aria-hidden /> {t('newForm')}
            </Button>
          ) : null}
        </div>
      </div>

      {failed ? (
        <ErrorState title={t('loadFailed')} onRetry={() => void load()} />
      ) : !data ? (
        <Card className="space-y-3 p-4">
          {Array.from({ length: 4 }, (_, i) => (
            <Skeleton key={i} className="h-10 w-full" />
          ))}
        </Card>
      ) : forms.length === 0 ? (
        <EmptyState
          icon={ClipboardList}
          title={filtered ? t('emptyFiltered') : t('emptyTitle')}
          description={filtered ? undefined : t('emptyDescription')}
          action={
            canEdit && !filtered ? (
              <Button onClick={() => setNewOpen(true)}>
                <Plus aria-hidden /> {t('newForm')}
              </Button>
            ) : undefined
          }
        />
      ) : (
        <>
          {/* Desktop: table */}
          <Card className="hidden overflow-hidden p-0 md:block">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('columns.title')}</TableHead>
                  <TableHead>{t('columns.status')}</TableHead>
                  <TableHead className="text-end">{t('columns.responses')}</TableHead>
                  <TableHead>{t('columns.lastResponse')}</TableHead>
                  <TableHead>{t('columns.createdBy')}</TableHead>
                  <TableHead className="w-10">
                    <span className="sr-only">{t('columns.actions')}</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {forms.map((f) => (
                  <TableRow key={f.id}>
                    <TableCell className="max-w-80">
                      <Link href={`/forms/${f.id}/edit`} className="block truncate font-medium text-foreground hover:underline">
                        {f.title}
                      </Link>
                    </TableCell>
                    <TableCell>
                      <FormStatusBadge status={f.status as FormStatus} />
                    </TableCell>
                    <TableCell className="text-end tabular-nums">{f.response_count.toLocaleString()}</TableCell>
                    <TableCell className="text-muted-foreground">{when(f.last_response_at)}</TableCell>
                    <TableCell className="max-w-40 truncate text-muted-foreground">{f.created_by_name ?? '—'}</TableCell>
                    <TableCell>{actions(f)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </Card>

          {/* Mobile: cards */}
          <div className="space-y-2 md:hidden">
            {forms.map((f) => (
              <Card key={f.id} className="flex items-start gap-3 p-4">
                <Link href={`/forms/${f.id}/edit`} className="min-w-0 flex-1 space-y-1.5">
                  <span className="block truncate font-medium text-foreground">{f.title}</span>
                  <span className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                    <FormStatusBadge status={f.status as FormStatus} />
                    <span>{t('responsesCount', { count: f.response_count })}</span>
                    {f.last_response_at ? <span>· {when(f.last_response_at)}</span> : null}
                  </span>
                </Link>
                {actions(f)}
              </Card>
            ))}
          </div>
        </>
      )}

      <NewFormDialog open={newOpen} onOpenChange={setNewOpen} />

      <Dialog open={deleting !== null} onOpenChange={(o) => !o && !busy && setDeleting(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('deleteTitle', { title: deleting?.title ?? '' })}</DialogTitle>
            <DialogDescription>
              {deleting && deleting.response_count > 0
                ? t('deleteWithResponses', { count: deleting.response_count })
                : t('deleteEmpty')}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDeleting(null)} disabled={busy}>
              {t('cancel')}
            </Button>
            <Button variant="destructive" onClick={() => void remove()} disabled={busy} className={cn(busy && 'opacity-70')}>
              <Trash2 aria-hidden /> {t('delete')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}

