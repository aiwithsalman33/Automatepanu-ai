'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import { useFormatter, useTranslations } from 'next-intl'
import { toast } from 'sonner'
import { BarChart3, Inbox, Loader2, Megaphone, Paperclip, Search, ShieldAlert, ShieldCheck, Table2, Trash2, X } from 'lucide-react'

import { AutoMessageStatusIcon } from '@/components/leads/auto-message-status'
import { LeadStatusBadge } from '@/components/leads/lead-status'
import { TagMenu } from '@/components/leads/tag-menu'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Checkbox } from '@/components/ui/checkbox'
import { EmptyState } from '@/components/ui/empty-state'
import { ErrorState } from '@/components/ui/error-state'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { SegmentedControl } from '@/components/ui/segmented-control'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { BROADCAST_PREFILL_KEY } from '@/lib/broadcast-prefill'
import type { FormView } from '@/lib/forms/forms-api'
import type { ResponseLead } from '@/lib/forms/responses-api'
import { answerText, responseColumns, type ResponseRow } from '@/lib/forms/responses-query'
import type { FormSchema } from '@/lib/forms/schema'
import type { AutoMessageStatus, LeadStatus } from '@/lib/meta/leads-query'
import { cn } from '@/lib/utils'
import { ResponseDrawer } from './response-drawer'
import { ResponsesExportMenu } from './responses-export-menu'
import { ResponsesStats, ResponsesSummary, type SummaryResponse } from './responses-summary'

export type ResponseListItem = Omit<ResponseRow, 'schema_snapshot'> & {
  lead: ResponseLead | null
  file_count: number
}

interface ListResponse {
  responses: ResponseListItem[]
  versions: Record<string, FormSchema>
  nextCursor: string | null
  counts: { new: number; spam: number }
  members: { userId: string; name: string | null }[]
  tags: { id: string; name: string; color: string | null }[]
  canEdit: boolean
  canExport: boolean
  canMarkSpam: boolean
  canDelete: boolean
}

type View = 'summary' | 'table'
const RANGES = ['all', 'today', '7', '30', '90', 'custom'] as const
type Range = (typeof RANGES)[number]

function localDay(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

function rangeDays(range: Range, from: string, to: string): { from: string | null; to: string | null } {
  if (range === 'all') return { from: null, to: null }
  if (range === 'custom') return { from: from || null, to: to || null }
  if (range === 'today') return { from: localDay(new Date()), to: null }
  return {
    from: localDay(new Date(Date.now() - (Number(range) - 1) * 86_400_000)),
    to: null,
  }
}

const TZ = () => Intl.DateTimeFormat().resolvedOptions().timeZone

/**
 * The Responses tab: counts, then a per-question summary or a table with
 * one row per response and one column per question (questions an older
 * version asked come last, marked "removed"). Search, dates, spam,
 * selection with bulk actions, export, and a drawer for one response
 * (?response=, so notifications can link straight to it).
 */
export function ResponsesTab({ form }: { form: FormView }) {
  const t = useTranslations('Forms.responses')
  const format = useFormatter()
  const router = useRouter()
  const pathname = usePathname()
  const params = useSearchParams()
  const openResponse = params.get('response')

  const [view, setView] = useState<View>(openResponse ? 'table' : 'summary')
  const [search, setSearch] = useState('')
  const [q, setQ] = useState('')
  const [range, setRange] = useState<Range>('all')
  const [customFrom, setCustomFrom] = useState('')
  const [customTo, setCustomTo] = useState('')
  const [showSpam, setShowSpam] = useState(false)

  const [data, setData] = useState<ListResponse | null>(null)
  const [extra, setExtra] = useState<ResponseListItem[]>([])
  const [versions, setVersions] = useState<Record<string, FormSchema>>({})
  const [cursor, setCursor] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [busy, setBusy] = useState(false)
  const [summary, setSummary] = useState<SummaryResponse | null>(null)
  const requestRef = useRef(0)

  const setResponseParam = useCallback(
    (id: string | null) => {
      const next = new URLSearchParams(params.toString())
      next.set('tab', 'responses')
      if (id) next.set('response', id)
      else next.delete('response')
      router.replace(`${pathname}?${next.toString()}`, { scroll: false })
    },
    [params, pathname, router]
  )

  // Debounced search box.
  useEffect(() => {
    const id = setTimeout(() => setQ(search.trim()), 300)
    return () => clearTimeout(id)
  }, [search])

  const queryString = useMemo(() => {
    const sp = new URLSearchParams()
    if (q) sp.set('q', q)
    const days = rangeDays(range, customFrom, customTo)
    if (days.from) sp.set('from', days.from)
    if (days.to) sp.set('to', days.to)
    sp.set('status', showSpam ? 'all' : 'new')
    sp.set('tz', TZ())
    return sp.toString()
  }, [q, range, customFrom, customTo, showSpam])

  const loadSummary = useCallback(async () => {
    try {
      const res = await fetch(`/api/forms/${form.id}/responses/summary?tz=${encodeURIComponent(TZ())}`, { cache: 'no-store' })
      if (res.ok) setSummary((await res.json()) as SummaryResponse)
    } catch {
      // The table still works; the counts stay as placeholders.
    }
  }, [form.id])

  const load = useCallback(async () => {
    const id = ++requestRef.current
    setFailed(false)
    try {
      const res = await fetch(`/api/forms/${form.id}/responses?${queryString}`, { cache: 'no-store' })
      if (!res.ok) throw new Error(String(res.status))
      const body = (await res.json()) as ListResponse
      if (id !== requestRef.current) return
      setData(body)
      setExtra([])
      setVersions(body.versions)
      setCursor(body.nextCursor)
      setSelected(new Set())
    } catch {
      if (id === requestRef.current) setFailed(true)
    }
  }, [form.id, queryString])

  useEffect(() => {
    void load()
  }, [load])
  useEffect(() => {
    void loadSummary()
  }, [loadSummary])

  const refresh = () => {
    void load()
    void loadSummary()
  }

  const loadMore = async () => {
    if (!cursor) return
    setLoadingMore(true)
    try {
      const res = await fetch(`/api/forms/${form.id}/responses?${queryString}&cursor=${encodeURIComponent(cursor)}`, { cache: 'no-store' })
      if (!res.ok) throw new Error()
      const body = (await res.json()) as ListResponse
      setExtra((prev) => [...prev, ...body.responses])
      setVersions((prev) => ({ ...prev, ...body.versions }))
      setCursor(body.nextCursor)
    } catch {
      toast.error(t('loadFailed'))
    } finally {
      setLoadingMore(false)
    }
  }

  const rows = useMemo(() => [...(data?.responses ?? []), ...extra], [data, extra])
  const memberName = useMemo(() => new Map((data?.members ?? []).map((m) => [m.userId, m.name])), [data])
  const current = form.published_schema ?? form.schema
  const columns = useMemo(() => {
    const older = Object.entries(versions)
      .sort(([a], [b]) => Number(b) - Number(a))
      .map(([, s]) => s)
    return responseColumns(current, older)
  }, [current, versions])
  const yes = t('drawer.yes')
  const filtered = Boolean(q || range !== 'all')

  // ── Actions ──────────────────────────────────────────────────────────

  const bulk = async (body: Record<string, unknown>) => {
    const res = await fetch(`/api/forms/${form.id}/responses/bulk`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    const out = (await res.json().catch(() => ({}))) as {
      error?: string
      updated?: number
      deleted?: number
      tagged?: number
    }
    if (!res.ok) throw new Error(out.error)
    return out
  }

  const setSpam = async (ids: string[], spam: boolean) => {
    setBusy(true)
    try {
      const out = await bulk({ action: spam ? 'spam' : 'restore', ids })
      toast.success(spam ? t('bulk.markedSpam', { count: out.updated ?? 0 }) : t('bulk.restored', { count: out.updated ?? 0 }))
      refresh()
    } catch (err) {
      toast.error(err instanceof Error && err.message ? err.message : t('bulk.failed'))
    } finally {
      setBusy(false)
    }
  }

  const deleteResponses = async (ids: string[]) => {
    if (ids.length === 0 || !window.confirm(t('bulk.deleteConfirm', { count: ids.length }))) return false
    setBusy(true)
    try {
      const out = await bulk({ action: 'delete', ids })
      toast.success(t('bulk.deleted', { count: out.deleted ?? 0 }))
      refresh()
      return true
    } catch (err) {
      toast.error(err instanceof Error && err.message ? err.message : t('bulk.failed'))
      return false
    } finally {
      setBusy(false)
    }
  }

  const addTag = async (tag: { tagId: string } | { newTag: string }) => {
    const ids = [...selected]
    if (!rows.some((r) => ids.includes(r.id) && r.contact_id)) {
      toast.error(t('bulk.noContacts'))
      return
    }
    setBusy(true)
    try {
      const out = await bulk({ action: 'tag', ids, ...tag })
      toast.success(t('bulk.tagged', { count: out.tagged ?? 0 }))
      if ('newTag' in tag) void load()
    } catch (err) {
      toast.error(err instanceof Error && err.message ? err.message : t('bulk.tagFailed'))
    } finally {
      setBusy(false)
    }
  }

  /** Hand the selected people's numbers to the broadcast wizard as its audience. */
  const sendTemplate = () => {
    const chosen = rows.filter((r) => selected.has(r.id) && r.phone)
    if (chosen.length === 0) {
      toast.error(t('bulk.noPhones'))
      return
    }
    const audience = [...new Map(chosen.map((r) => [r.phone!, { phone: r.phone!, name: r.name ?? undefined }])).values()]
    try {
      sessionStorage.setItem(BROADCAST_PREFILL_KEY, JSON.stringify({ csvContacts: audience, at: Date.now() }))
    } catch {
      // Private mode / quota: the wizard just opens without an audience.
    }
    router.push('/broadcasts/new?prefill=forms')
  }

  const setOneStatus = async (id: string, status: 'new' | 'spam') => {
    try {
      const res = await fetch(`/api/forms/${form.id}/responses/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status }),
      })
      const out = (await res.json().catch(() => ({}))) as { error?: string }
      if (!res.ok) throw new Error(out.error)
      toast.success(status === 'spam' ? t('bulk.markedSpam', { count: 1 }) : t('bulk.restored', { count: 1 }))
      refresh()
      return true
    } catch (err) {
      toast.error(err instanceof Error && err.message ? err.message : t('bulk.failed'))
      return false
    }
  }

  const deleteOne = async (id: string) => {
    if (!window.confirm(t('bulk.deleteConfirm', { count: 1 }))) return false
    try {
      const res = await fetch(`/api/forms/${form.id}/responses/${id}`, {
        method: 'DELETE',
      })
      const out = (await res.json().catch(() => ({}))) as { error?: string }
      if (!res.ok) throw new Error(out.error)
      toast.success(t('bulk.deleted', { count: 1 }))
      setResponseParam(null)
      refresh()
      return true
    } catch (err) {
      toast.error(err instanceof Error && err.message ? err.message : t('bulk.failed'))
      return false
    }
  }

  // ── Render ───────────────────────────────────────────────────────────

  const nothingYet = data && rows.length === 0 && !filtered && !showSpam && data.counts.new === 0 && data.counts.spam === 0
  const exportQuery = view === 'table' ? queryString : `status=new&tz=${encodeURIComponent(TZ())}`
  const allChecked = rows.length > 0 && rows.every((r) => selected.has(r.id))
  const someChecked = rows.some((r) => selected.has(r.id))
  const selectedIds = view === 'table' ? [...selected] : []
  // Viewers have no bulk action, so no checkboxes.
  const selectable = Boolean(data?.canExport || data?.canMarkSpam)

  if (failed && !data) return <ErrorState onRetry={() => void load()} />

  if (nothingYet) {
    return (
      <EmptyState icon={Inbox} title={t('emptyTitle')} description={form.status === 'draft' ? t('emptyDraft') : t('emptyDescription')} />
    )
  }

  return (
    <div className="space-y-4">
      <ResponsesStats counts={summary?.counts ?? null} />

      <div className="flex flex-wrap items-center gap-2">
        <SegmentedControl<View>
          value={view}
          onValueChange={setView}
          aria-label={t('views.label')}
          size="sm"
          options={[
            {
              value: 'summary',
              label: t('views.summary'),
              icon: <BarChart3 className="size-4" aria-hidden />,
            },
            {
              value: 'table',
              label: t('views.table'),
              icon: <Table2 className="size-4" aria-hidden />,
            },
          ]}
        />
        <div className="ml-auto flex items-center gap-2">
          {data?.canExport ? <ResponsesExportMenu formId={form.id} queryString={exportQuery} selectedIds={selectedIds} /> : null}
        </div>
      </div>

      {view === 'summary' ? (
        <ResponsesSummary data={summary} onShowTable={() => setView('table')} />
      ) : (
        <>
          <div className="bg-card shadow-card ring-border flex flex-wrap items-center gap-2 rounded-xl p-3 ring-1">
            <div className="relative w-full sm:w-64">
              <Search className="text-muted-foreground pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2" aria-hidden />
              <Input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={t('filters.search')}
                aria-label={t('filters.search')}
                className="pl-9"
                maxLength={100}
              />
            </div>
            <Select value={range} onValueChange={(v) => setRange(v as Range)}>
              <SelectTrigger className="w-[calc(50%-0.25rem)] sm:w-40" aria-label={t('filters.range')}>
                <SelectValue>{rangeLabel(t, range)}</SelectValue>
              </SelectTrigger>
              <SelectContent>
                {RANGES.map((r) => (
                  <SelectItem key={r} value={r}>
                    {rangeLabel(t, r)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {range === 'custom' ? (
              <div className="flex items-center gap-1.5">
                <Input
                  type="date"
                  value={customFrom}
                  max={customTo || undefined}
                  onChange={(e) => setCustomFrom(e.target.value)}
                  aria-label={t('filters.from')}
                  className="w-36"
                />
                <span className="text-muted-foreground" aria-hidden>
                  –
                </span>
                <Input
                  type="date"
                  value={customTo}
                  min={customFrom || undefined}
                  onChange={(e) => setCustomTo(e.target.value)}
                  aria-label={t('filters.to')}
                  className="w-36"
                />
              </div>
            ) : null}
            <div className="flex items-center gap-2 px-1">
              <Switch id="responses-show-spam" checked={showSpam} onCheckedChange={(v) => setShowSpam(Boolean(v))} />
              <Label htmlFor="responses-show-spam" className="text-sm font-normal">
                {t('filters.showSpam')}
                {data?.counts.spam ? <span className="text-muted-foreground ms-1 tabular-nums">({data.counts.spam})</span> : null}
              </Label>
            </div>
            {filtered ? (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  setSearch('')
                  setRange('all')
                  setCustomFrom('')
                  setCustomTo('')
                }}
              >
                <X aria-hidden /> {t('filters.clear')}
              </Button>
            ) : null}
          </div>

          {someChecked && data && (data.canMarkSpam || data.canExport) ? (
            <div className="border-border bg-primary-soft/40 flex flex-wrap items-center gap-2 rounded-xl border px-3 py-2">
              <span className="text-sm font-medium">{t('bulk.selected', { count: selected.size })}</span>
              {data.canMarkSpam ? (
                <>
                  <Button variant="outline" size="sm" onClick={() => void setSpam([...selected], true)} disabled={busy}>
                    <ShieldAlert aria-hidden /> {t('bulk.markSpam')}
                  </Button>
                  {showSpam ? (
                    <Button variant="outline" size="sm" onClick={() => void setSpam([...selected], false)} disabled={busy}>
                      <ShieldCheck aria-hidden /> {t('bulk.notSpam')}
                    </Button>
                  ) : null}
                  {data.tags.length > 0 || data.canEdit ? (
                    <TagMenu
                      tags={data.tags}
                      canCreate={data.canEdit}
                      disabled={busy}
                      label={t('bulk.addTag')}
                      onPick={(tagId) => void addTag({ tagId })}
                      onCreate={(name) => void addTag({ newTag: name })}
                    />
                  ) : null}
                  <Button variant="outline" size="sm" onClick={sendTemplate} disabled={busy}>
                    <Megaphone aria-hidden /> {t('bulk.sendTemplate')}
                  </Button>
                </>
              ) : null}
              {data.canDelete ? (
                <Button
                  variant="outline"
                  size="sm"
                  className="text-destructive hover:text-destructive"
                  onClick={() => void deleteResponses([...selected])}
                  disabled={busy}
                >
                  <Trash2 aria-hidden /> {t('bulk.delete')}
                </Button>
              ) : null}
              <Button variant="ghost" size="sm" onClick={() => setSelected(new Set())}>
                {t('bulk.clear')}
              </Button>
            </div>
          ) : null}

          <Card className="rounded-2xl py-0">
            {!data ? (
              <div className="space-y-2 p-4">
                {Array.from({ length: 6 }).map((_, i) => (
                  <Skeleton key={i} className="h-10 w-full" />
                ))}
              </div>
            ) : rows.length === 0 ? (
              <EmptyState compact icon={Search} title={t('noMatch.title')} description={t('noMatch.description')} />
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    {selectable ? (
                      <TableHead className="w-10 pl-4">
                        <Checkbox
                          checked={allChecked}
                          indeterminate={someChecked && !allChecked}
                          onCheckedChange={(v) => setSelected(v ? new Set(rows.map((r) => r.id)) : new Set())}
                          aria-label={t('bulk.selectAll')}
                        />
                      </TableHead>
                    ) : null}
                    <TableHead className={cn('whitespace-nowrap', !selectable && 'pl-4')}>{t('table.submitted')}</TableHead>
                    <TableHead>{t('table.name')}</TableHead>
                    <TableHead>{t('table.phone')}</TableHead>
                    <TableHead>{t('table.email')}</TableHead>
                    <TableHead>{t('table.status')}</TableHead>
                    <TableHead className="whitespace-nowrap">{t('table.leadStatus')}</TableHead>
                    <TableHead className="whitespace-nowrap">{t('table.assigned')}</TableHead>
                    <TableHead className="text-center">{t('table.whatsapp')}</TableHead>
                    <TableHead className="whitespace-nowrap">{t('table.utmSource')}</TableHead>
                    <TableHead className="whitespace-nowrap">{t('table.utmCampaign')}</TableHead>
                    {columns.map((c) => (
                      <TableHead key={c.id} className={cn('max-w-[16rem] whitespace-nowrap', c.removed && 'text-muted-foreground')}>
                        <span className="block truncate" title={c.label}>
                          {c.label}
                        </span>
                        {c.removed ? <span className="block text-[11px] font-normal">{t('table.removed')}</span> : null}
                      </TableHead>
                    ))}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rows.map((r) => {
                    const snapshot = versions[String(r.form_version)] ?? null
                    const label = r.name ?? r.phone ?? r.email ?? t('noName')
                    return (
                      <TableRow
                        key={r.id}
                        data-state={selected.has(r.id) ? 'selected' : undefined}
                        className={cn('cursor-pointer', r.status === 'spam' && 'opacity-70')}
                        onClick={() => setResponseParam(r.id)}
                      >
                        {selectable ? (
                          <TableCell className="pl-4" onClick={(e) => e.stopPropagation()}>
                            <Checkbox
                              checked={selected.has(r.id)}
                              onCheckedChange={(v) =>
                                setSelected((s) => {
                                  const next = new Set(s)
                                  if (v) next.add(r.id)
                                  else next.delete(r.id)
                                  return next
                                })
                              }
                              aria-label={t('bulk.select', { name: label })}
                            />
                          </TableCell>
                        ) : null}
                        <TableCell className={cn('text-muted-foreground whitespace-nowrap', !selectable && 'pl-4')}>
                          <time dateTime={r.submitted_at}>
                            {format.dateTime(new Date(r.submitted_at), {
                              dateStyle: 'medium',
                              timeStyle: 'short',
                            })}
                          </time>
                        </TableCell>
                        <TableCell className="max-w-[14rem]">
                          <button
                            type="button"
                            className="text-foreground focus-visible:ring-ring block max-w-full truncate text-left font-medium hover:underline focus-visible:ring-2 focus-visible:outline-none"
                            onClick={(e) => {
                              e.stopPropagation()
                              setResponseParam(r.id)
                            }}
                          >
                            {r.name ?? t('noName')}
                          </button>
                          {r.reference ? <span className="text-muted-foreground block font-mono text-[11px]">{r.reference}</span> : null}
                        </TableCell>
                        <TableCell className="whitespace-nowrap">{r.phone ?? r.phone_raw ?? '—'}</TableCell>
                        <TableCell className="max-w-[14rem] truncate">{r.email ?? '—'}</TableCell>
                        <TableCell>
                          {r.status === 'spam' ? (
                            <Badge variant="warning">{t('status.spam')}</Badge>
                          ) : (
                            <Badge variant="soft">{t('status.new')}</Badge>
                          )}
                        </TableCell>
                        <TableCell>{r.lead ? <LeadStatusBadge status={r.lead.status as LeadStatus} /> : '—'}</TableCell>
                        <TableCell className="max-w-[10rem] truncate">
                          {r.lead?.assigned_to ? (
                            (memberName.get(r.lead.assigned_to) ?? '—')
                          ) : r.lead ? (
                            <span className="text-muted-foreground">{t('unassigned')}</span>
                          ) : (
                            '—'
                          )}
                        </TableCell>
                        <TableCell className="text-center" onClick={(e) => e.stopPropagation()}>
                          {r.lead ? (
                            <AutoMessageStatusIcon
                              status={r.lead.auto_message_status as AutoMessageStatus | null}
                              error={r.lead.auto_message_error}
                            />
                          ) : (
                            '—'
                          )}
                        </TableCell>
                        <TableCell className="max-w-[10rem] truncate">{r.utm?.utm_source || '—'}</TableCell>
                        <TableCell className="max-w-[10rem] truncate">{r.utm?.utm_campaign || '—'}</TableCell>
                        {columns.map((c) => {
                          const text = answerText(snapshot, c, r.answers, yes)
                          return (
                            <TableCell key={c.id} className="max-w-[16rem] truncate" title={text || undefined}>
                              {c.field.type === 'file_upload' && text ? (
                                <span className="inline-flex items-center gap-1">
                                  <Paperclip className="text-muted-foreground size-3.5 shrink-0" aria-hidden />
                                  <span className="truncate">{text}</span>
                                </span>
                              ) : (
                                text || <span className="text-muted-foreground">—</span>
                              )}
                            </TableCell>
                          )
                        })}
                      </TableRow>
                    )
                  })}
                </TableBody>
              </Table>
            )}
          </Card>

          {cursor ? (
            <div className="flex justify-center">
              <Button variant="outline" onClick={loadMore} disabled={loadingMore}>
                {loadingMore ? <Loader2 className="animate-spin" aria-hidden /> : null}
                {t('loadMore')}
              </Button>
            </div>
          ) : null}
        </>
      )}

      <ResponseDrawer
        formId={form.id}
        responseId={openResponse}
        canMarkSpam={Boolean(data?.canMarkSpam)}
        canDelete={Boolean(data?.canDelete)}
        onClose={() => setResponseParam(null)}
        onStatus={setOneStatus}
        onDelete={deleteOne}
      />
    </div>
  )
}

function rangeLabel(t: ReturnType<typeof useTranslations<'Forms.responses'>>, r: Range): string {
  if (r === 'all') return t('filters.allTime')
  if (r === 'today') return t('filters.today')
  if (r === 'custom') return t('filters.custom')
  return t('filters.lastDays', { days: Number(r) })
}
