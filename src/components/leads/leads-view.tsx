'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { LeadsStats } from './leads-stats'
import Link from 'next/link'
import { useRouter, useSearchParams } from 'next/navigation'
import { useFormatter, useNow, useTranslations } from 'next-intl'
import { toast } from 'sonner'
import { CircleAlert, ClipboardList, History, Loader2, Magnet, Megaphone, Plug, Plus, Search, Trash2, X } from 'lucide-react'

import { Button, buttonVariants } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Checkbox } from '@/components/ui/checkbox'
import { EmptyState } from '@/components/ui/empty-state'
import { ErrorState } from '@/components/ui/error-state'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { PersonAvatar } from '@/components/ui/person-avatar'
import {
  AUTO_MESSAGE_FILTERS,
  isAutoMessageFilter,
  isLeadSourceFilter,
  isLeadStatus,
  LEAD_STATUSES,
  type AutoMessageFilter,
  type LeadRow,
  type LeadSourceFilter,
  type LeadStatus,
} from '@/lib/meta/leads-query'
import { BROADCAST_PREFILL_KEY } from '@/lib/broadcast-prefill'
import { cn } from '@/lib/utils'
import { AddLeadDialog } from './add-lead-dialog'
import { AutoMessageStatusIcon } from './auto-message-status'
import { ExportMenu } from './export-menu'
import { LeadDrawer } from './lead-drawer'
import { LeadStatusBadge, LeadStatusSelect } from './lead-status'
import { TagMenu } from './tag-menu'

export type LeadListItem = LeadRow & { form_name: string | null }

export interface LeadsResponse {
  leads: LeadListItem[]
  nextCursor: string | null
  forms: { formId: string; name: string | null; pageId: string }[]
  campaigns: { campaignId: string; name: string | null }[]
  members: { userId: string; name: string | null }[]
  connection: string
  pages: {
    pageId: string
    name: string | null
    syncedAt: string | null
    backfillRequestedAt: string | null
    backfilledAt: string | null
    syncError: string | null
  }[]
  tags: { id: string; name: string; color: string | null }[]
  /** Tab counts for the whole workspace; null when they couldn't be read. */
  counts: { all: number; meta: number; manual: number; form: number } | null
  canEdit: boolean
  canManage: boolean
  canCreateTags: boolean
  /** Settings → Auto-assign is on for leads. */
  autoAssign?: boolean
}

/** All leads · From Meta · Website forms · Added by hand (the ?source filter). */
const SOURCE_TABS = ['all', 'meta', 'form', 'manual'] as const

const RANGES = ['all', '7', '30', '90'] as const
type Range = (typeof RANGES)[number]
const UNASSIGNED = '__none__'
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** ?assigned: 'me', 'none' (unassigned) or a member's user id. */
function readAssigned(v: string | null): string | null {
  return v === 'me' || v === 'none' || (v && UUID.test(v)) ? v : null
}

function rangeFrom(range: Range): string | null {
  if (range === 'all') return null
  const d = new Date(Date.now() - (Number(range) - 1) * 86400_000)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/**
 * The Leads page. Filters live in the URL (?q, status, assigned, form,
 * campaign, page, auto, range, lead) so a filtered view can be shared and the drawer survives
 * a reload. Newest first; "Load more" follows the keyset cursor.
 */
export function LeadsView() {
  const t = useTranslations('Leads')
  const tErr = useTranslations('Api.meta.errors')
  const format = useFormatter()
  const now = useNow({ updateInterval: 60_000 })
  const router = useRouter()
  const params = useSearchParams()

  const q = params.get('q') ?? ''
  const statusParam = params.get('status')
  const status: LeadStatus | null = isLeadStatus(statusParam) ? statusParam : null
  const form = params.get('form')
  const campaign = params.get('campaign')
  const pageFilter = params.get('page')
  const autoParam = params.get('auto')
  const auto: AutoMessageFilter | null = isAutoMessageFilter(autoParam) ? autoParam : null
  const rawRange = params.get('range')
  const range: Range = (RANGES as readonly string[]).includes(rawRange ?? '') ? (rawRange as Range) : 'all'
  const openLead = params.get('lead')
  const sourceParam = params.get('source')
  const source: LeadSourceFilter | null = isLeadSourceFilter(sourceParam) ? sourceParam : null
  const assigned = readAssigned(params.get('assigned'))

  const [data, setData] = useState<LeadsResponse | null>(null)
  const [extra, setExtra] = useState<LeadListItem[]>([])
  const [cursor, setCursor] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [search, setSearch] = useState(q)
  const [busy, setBusy] = useState(false)
  const [addOpen, setAddOpen] = useState(false)
  const requestRef = useRef(0)

  const setParams = useCallback(
    (patch: Record<string, string | null>) => {
      const next = new URLSearchParams(params.toString())
      for (const [k, v] of Object.entries(patch)) {
        if (v === null || v === '') next.delete(k)
        else next.set(k, v)
      }
      router.replace(`/leads${next.size ? `?${next.toString()}` : ''}`, { scroll: false })
    },
    [params, router],
  )

  // Debounced search box → ?q
  useEffect(() => {
    if (search === q) return
    const id = setTimeout(() => setParams({ q: search.trim() || null }), 300)
    return () => clearTimeout(id)
  }, [search, q, setParams])

  const queryString = useMemo(() => {
    const sp = new URLSearchParams()
    if (q) sp.set('q', q)
    if (status) sp.set('status', status)
    if (assigned) sp.set('assigned', assigned)
    if (form) sp.set('form', form)
    if (campaign) sp.set('campaign', campaign)
    if (pageFilter) sp.set('page', pageFilter)
    if (auto) sp.set('auto_message', auto)
    if (source) sp.set('source', source)
    const from = rangeFrom(range)
    if (from) sp.set('from', from)
    sp.set('tz', Intl.DateTimeFormat().resolvedOptions().timeZone)
    return sp.toString()
  }, [q, status, assigned, form, campaign, pageFilter, auto, source, range])

  const load = useCallback(async () => {
    const id = ++requestRef.current
    setFailed(false)
    try {
      const res = await fetch(`/api/leads?${queryString}`, { cache: 'no-store' })
      if (!res.ok) throw new Error(String(res.status))
      const body = (await res.json()) as LeadsResponse
      if (id !== requestRef.current) return
      setData(body)
      setExtra([])
      setCursor(body.nextCursor)
      setSelected(new Set())
    } catch {
      if (id === requestRef.current) setFailed(true)
    }
  }, [queryString])

  useEffect(() => {
    void load()
  }, [load])

  // A Page whose last read from Meta failed: say why instead of spinning.
  const syncFailure = data?.pages.find((p) => p.syncError) ?? null
  const backfilling = data?.pages.some((p) => p.backfillRequestedAt && !p.syncError) ?? false

  // Keep the list current without a reload: every 5 s during a backfill,
  // otherwise every 20 s while the tab is visible (the server asks Meta
  // for new leads every minute; webhooks land within seconds).
  useEffect(() => {
    const tick = () => {
      if (document.visibilityState === 'visible') void load()
    }
    const id = setInterval(tick, backfilling ? 5_000 : 20_000)
    document.addEventListener('visibilitychange', tick)
    return () => {
      clearInterval(id)
      document.removeEventListener('visibilitychange', tick)
    }
  }, [backfilling, load])

  const loadMore = async () => {
    if (!cursor) return
    setLoadingMore(true)
    try {
      const res = await fetch(`/api/leads?${queryString}&cursor=${encodeURIComponent(cursor)}`, { cache: 'no-store' })
      if (!res.ok) throw new Error()
      const body = (await res.json()) as LeadsResponse
      setExtra((prev) => [...prev, ...body.leads])
      setCursor(body.nextCursor)
    } catch {
      toast.error(t('loadFailed'))
    } finally {
      setLoadingMore(false)
    }
  }

  const leads = useMemo(() => [...(data?.leads ?? []), ...extra], [data, extra])
  const filtered = Boolean(q || status || assigned || form || campaign || pageFilter || auto || range !== 'all')
  const memberName = useMemo(() => new Map((data?.members ?? []).map((m) => [m.userId, m.name])), [data])

  const update = async (ids: string[], patch: { status?: LeadStatus; assignedTo?: string | null }) => {
    setBusy(true)
    try {
      const res = await fetch('/api/leads', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids, ...patch }),
      })
      if (!res.ok) throw new Error()
      const apply = (l: LeadListItem): LeadListItem =>
        ids.includes(l.id)
          ? {
              ...l,
              ...(patch.status ? { status: patch.status } : {}),
              ...(patch.assignedTo !== undefined ? { assigned_to: patch.assignedTo } : {}),
            }
          : l
      setData((d) => (d ? { ...d, leads: d.leads.map(apply) } : d))
      setExtra((e) => e.map(apply))
      toast.success(t('updated', { count: ids.length }))
      return true
    } catch {
      toast.error(t('updateFailed'))
      return false
    } finally {
      setBusy(false)
    }
  }

  /** Tag the selected leads' contacts with an existing tag, or a new one (admins). */
  const addTag = async (tag: { tagId: string } | { newTag: string }) => {
    const ids = [...selected]
    if (!leads.some((l) => ids.includes(l.id) && l.contact_id)) {
      toast.error(t('bulk.noContacts'))
      return
    }
    setBusy(true)
    try {
      const res = await fetch('/api/leads', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify('tagId' in tag ? { ids, addTagId: tag.tagId } : { ids, newTag: tag.newTag }),
      })
      const body = (await res.json().catch(() => ({}))) as { tagged?: number; error?: string }
      if (!res.ok) throw new Error(body.error)
      toast.success(t('bulk.tagged', { count: body.tagged ?? 0 }))
      // A new tag: refresh the list so it shows up in the pickers.
      if ('newTag' in tag) void load()
    } catch (err) {
      toast.error(err instanceof Error && err.message ? err.message : t('bulk.tagFailed'))
    } finally {
      setBusy(false)
    }
  }

  /** Hand the selected leads' numbers to the broadcast wizard as its audience. */
  const sendTemplate = () => {
    const chosen = leads.filter((l) => selected.has(l.id) && l.phone)
    if (chosen.length === 0) {
      toast.error(t('bulk.noContacts'))
      return
    }
    const rows = [...new Map(chosen.map((l) => [l.phone!, { phone: l.phone!, name: l.full_name ?? undefined }])).values()]
    try {
      sessionStorage.setItem(BROADCAST_PREFILL_KEY, JSON.stringify({ csvContacts: rows, at: Date.now() }))
    } catch {
      // Private mode / quota: the wizard just opens without an audience.
    }
    router.push('/broadcasts/new?prefill=leads')
  }

  /** Owner/admin: delete leads (their contacts and chats are kept). */
  const deleteLeads = async (ids: string[]) => {
    if (ids.length === 0 || !window.confirm(t('delete.confirm', { count: ids.length }))) return false
    setBusy(true)
    try {
      const res = await fetch('/api/leads', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids }),
      })
      const body = (await res.json().catch(() => ({}))) as { deleted?: number; error?: string }
      if (!res.ok) throw new Error(body.error)
      const gone = new Set(ids)
      setData((d) => (d ? { ...d, leads: d.leads.filter((l) => !gone.has(l.id)) } : d))
      setExtra((e) => e.filter((l) => !gone.has(l.id)))
      setSelected(new Set())
      toast.success(t('delete.done', { count: body.deleted ?? ids.length }))
      return true
    } catch (err) {
      toast.error(err instanceof Error && err.message ? err.message : t('delete.failed'))
      return false
    } finally {
      setBusy(false)
    }
  }

  const addButton = (variant: 'default' | 'outline' = 'default') =>
    data?.canEdit ? (
      <Button variant={variant} size="sm" onClick={() => setAddOpen(true)}>
        <Plus aria-hidden /> {t('add.button')}
      </Button>
    ) : null

  const addDialog = (
    <AddLeadDialog
      open={addOpen}
      onOpenChange={setAddOpen}
      members={data?.members ?? []}
      tags={data?.tags ?? []}
      canCreateTags={data?.canCreateTags ?? false}
      autoAssign={data?.autoAssign ?? false}
      onAdded={(id) => {
        void load()
        setParams({ lead: id })
      }}
    />
  )

  const backfill = async () => {
    setBusy(true)
    try {
      const res = await fetch('/api/meta/leads/backfill', { method: 'POST' })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(body.error)
      toast.success(t('backfill.started'))
      void load()
    } catch (err) {
      toast.error(err instanceof Error && err.message ? err.message : t('backfill.failed'))
    } finally {
      setBusy(false)
    }
  }

  if (failed && !data) return <ErrorState onRetry={() => void load()} />

  if (data && leads.length === 0 && !filtered && !source && (data.connection === 'not_connected' || data.pages.length === 0)) {
    const kind = data.connection === 'not_connected' ? 'notConnected' : 'noPages'
    return (
      <>
        <EmptyState
          icon={kind === 'notConnected' ? Plug : Magnet}
          title={t(`empty.${kind}.title`)}
          description={t(`empty.${kind}.description`)}
          action={
            data.canManage || data.canEdit ? (
              <div className="flex flex-wrap justify-center gap-2">
                {data.canManage ? (
                  <Link href="/settings?tab=meta" className={buttonVariants()}>
                    {t(`empty.${kind}.action`)}
                  </Link>
                ) : null}
                {addButton('outline')}
              </div>
            ) : undefined
          }
        />
        {addDialog}
      </>
    )
  }

  const allChecked = leads.length > 0 && leads.every((l) => selected.has(l.id))
  const someChecked = leads.some((l) => selected.has(l.id))
  const lastSync = data?.pages.map((p) => p.syncedAt).filter(Boolean).sort().at(-1) ?? null

  return (
    <div className="space-y-4">
      <LeadsStats total={data?.counts?.all ?? null} />

      {/* Where leads came from: every lead, Meta lead forms, or added by hand */}
      <Tabs value={source ?? 'all'} onValueChange={(v) => setParams({ source: v === 'all' ? null : String(v) })}>
        <TabsList aria-label={t('tabs.label')}>
          {SOURCE_TABS.map((k) => (
            <TabsTrigger key={k} value={k} className="group gap-1.5 px-3">
              {t(`tabs.${k}`)}
              {data?.counts ? (
                <span className="rounded-full bg-muted px-1.5 text-[11px] font-semibold text-muted-foreground tabular-nums group-data-active:bg-primary group-data-active:text-primary-foreground">
                  {data.counts[k].toLocaleString()}
                </span>
              ) : null}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>

      {/* Filters: one toolbar card above the list (two columns on phones) */}
      <div className="flex flex-wrap items-center gap-2 rounded-xl bg-card p-3 shadow-card ring-1 ring-border">
        <div className="relative w-full sm:w-64">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={t('filters.search')}
            aria-label={t('filters.search')}
            className="pl-9"
          />
        </div>
        <Select value={status ?? 'all'} onValueChange={(v) => setParams({ status: v === 'all' ? null : v })}>
          <SelectTrigger className="w-[calc(50%-0.25rem)] sm:w-40" aria-label={t('filters.status')}>
            <SelectValue>{status ? t(`status.${status}`) : t('filters.allStatuses')}</SelectValue>
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">{t('filters.allStatuses')}</SelectItem>
            {LEAD_STATUSES.map((s) => (
              <SelectItem key={s} value={s}>
                {t(`status.${s}`)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select value={assigned ?? 'all'} onValueChange={(v) => setParams({ assigned: v === 'all' ? null : v })}>
          <SelectTrigger className="w-[calc(50%-0.25rem)] sm:w-44" aria-label={t('filters.assignee')}>
            <SelectValue>
              {assigned === 'me'
                ? t('filters.assignedToMe')
                : assigned === 'none'
                  ? t('unassigned')
                  : assigned
                    ? (memberName.get(assigned) ?? '—')
                    : t('filters.anyAssignee')}
            </SelectValue>
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">{t('filters.anyAssignee')}</SelectItem>
            <SelectItem value="me">{t('filters.assignedToMe')}</SelectItem>
            <SelectItem value="none">{t('unassigned')}</SelectItem>
            {(data?.members ?? []).map((m) => (
              <SelectItem key={m.userId} value={m.userId}>
                {m.name ?? m.userId}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {data && data.forms.length > 0 ? (
          <Select value={form ?? 'all'} onValueChange={(v) => setParams({ form: v === 'all' ? null : v })}>
            <SelectTrigger className="w-[calc(50%-0.25rem)] sm:w-48" aria-label={t('filters.form')}>
              <SelectValue>
                {form ? (data.forms.find((f) => f.formId === form)?.name ?? form) : t('filters.allForms')}
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">{t('filters.allForms')}</SelectItem>
              {data.forms.map((f) => (
                <SelectItem key={f.formId} value={f.formId}>
                  {f.name ?? f.formId}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : null}
        {data && data.campaigns.length > 0 ? (
          <Select value={campaign ?? 'all'} onValueChange={(v) => setParams({ campaign: v === 'all' ? null : v })}>
            <SelectTrigger className="w-[calc(50%-0.25rem)] sm:w-52" aria-label={t('filters.campaign')}>
              <SelectValue>
                {campaign
                  ? (data.campaigns.find((c) => c.campaignId === campaign)?.name ?? campaign)
                  : t('filters.allCampaigns')}
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">{t('filters.allCampaigns')}</SelectItem>
              {data.campaigns.map((c) => (
                <SelectItem key={c.campaignId} value={c.campaignId}>
                  {c.name ?? c.campaignId}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : null}
        {data && data.pages.length > 1 ? (
          <Select value={pageFilter ?? 'all'} onValueChange={(v) => setParams({ page: v === 'all' ? null : v })}>
            <SelectTrigger className="w-[calc(50%-0.25rem)] sm:w-48" aria-label={t('filters.page')}>
              <SelectValue>
                {pageFilter ? (data.pages.find((pg) => pg.pageId === pageFilter)?.name ?? pageFilter) : t('filters.allPages')}
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">{t('filters.allPages')}</SelectItem>
              {data.pages.map((pg) => (
                <SelectItem key={pg.pageId} value={pg.pageId}>
                  {pg.name ?? pg.pageId}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : null}
        <Select value={auto ?? 'all'} onValueChange={(v) => setParams({ auto: v === 'all' ? null : v })}>
          <SelectTrigger className="w-[calc(50%-0.25rem)] sm:w-48" aria-label={t('filters.autoMessage')}>
            <SelectValue>{auto ? t(`autoMessage.${auto}`) : t('filters.allAutoMessages')}</SelectValue>
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">{t('filters.allAutoMessages')}</SelectItem>
            {AUTO_MESSAGE_FILTERS.map((a) => (
              <SelectItem key={a} value={a}>
                {t(`autoMessage.${a}`)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select value={range} onValueChange={(v) => setParams({ range: v === 'all' ? null : v })}>
          <SelectTrigger className="w-[calc(50%-0.25rem)] sm:w-40" aria-label={t('filters.range')}>
            <SelectValue>{range === 'all' ? t('filters.allTime') : t('filters.lastDays', { days: Number(range) })}</SelectValue>
          </SelectTrigger>
          <SelectContent>
            {RANGES.map((r) => (
              <SelectItem key={r} value={r}>
                {r === 'all' ? t('filters.allTime') : t('filters.lastDays', { days: Number(r) })}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {filtered ? (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              setSearch('')
              setParams({ q: null, status: null, assigned: null, form: null, campaign: null, page: null, auto: null, range: null })
            }}
          >
            <X aria-hidden /> {t('filters.clear')}
          </Button>
        ) : null}
        <div className="ml-auto flex items-center gap-3 text-xs text-muted-foreground">
          {backfilling ? (
            <span className="inline-flex items-center gap-1.5">
              <Loader2 className="size-3.5 animate-spin" aria-hidden /> {t('backfill.running')}
            </span>
          ) : lastSync ? (
            <span>{t('lastChecked', { time: format.relativeTime(new Date(lastSync), now) })}</span>
          ) : null}
          {data?.canManage && data.pages.length > 0 ? (
            <Button variant="outline" size="sm" onClick={backfill} disabled={busy || backfilling}>
              <History aria-hidden /> {t('backfill.action')}
            </Button>
          ) : null}
          {data?.canEdit && leads.length > 0 ? (
            <ExportMenu queryString={queryString} selectedIds={[...selected]} />
          ) : null}
          {addButton()}
        </div>
      </div>

      {syncFailure ? (
        <div
          role="alert"
          className="flex flex-wrap items-start gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-500/40 dark:bg-amber-500/10 dark:text-amber-200"
        >
          <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
          <span className="flex-1">
            {t('syncError', {
              page: syncFailure.name ?? syncFailure.pageId,
              reason: tErr.has(syncFailure.syncError as never)
                ? tErr(syncFailure.syncError as never)
                : tErr('unknown'),
            })}
          </span>
          {data?.canManage ? (
            <Link href="/settings?tab=meta" className="font-medium underline underline-offset-2">
              {t('syncErrorFix')}
            </Link>
          ) : null}
        </div>
      ) : null}

      {/* Bulk actions */}
      {someChecked && data?.canEdit ? (
        <div className="flex flex-wrap items-center gap-2 rounded-xl border border-border bg-primary-soft/40 px-3 py-2">
          <span className="text-sm font-medium">{t('bulk.selected', { count: selected.size })}</span>
          <LeadStatusSelect
            value={null}
            label={t('bulk.setStatus')}
            placeholder={t('bulk.setStatus')}
            className="h-8 w-40"
            disabled={busy}
            onChange={(s) => void update([...selected], { status: s })}
          />
          <Select
            value=""
            onValueChange={(v) => v && void update([...selected], { assignedTo: v === UNASSIGNED ? null : v })}
            disabled={busy}
          >
            <SelectTrigger className="h-8 w-44" aria-label={t('bulk.assign')}>
              <SelectValue>{t('bulk.assign')}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={UNASSIGNED}>{t('unassigned')}</SelectItem>
              {(data?.members ?? []).map((m) => (
                <SelectItem key={m.userId} value={m.userId}>
                  {m.name ?? m.userId}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {data && (data.tags.length > 0 || data.canCreateTags) ? (
            <TagMenu
              tags={data.tags}
              canCreate={data.canCreateTags}
              disabled={busy}
              label={t('bulk.addTag')}
              onPick={(tagId) => void addTag({ tagId })}
              onCreate={(name) => void addTag({ newTag: name })}
            />
          ) : null}
          <Button variant="outline" size="sm" onClick={sendTemplate} disabled={busy}>
            <Megaphone aria-hidden /> {t('bulk.sendTemplate')}
          </Button>
          {data?.canManage ? (
            <Button
              variant="outline"
              size="sm"
              className="text-destructive hover:text-destructive"
              onClick={() => void deleteLeads([...selected])}
              disabled={busy}
            >
              <Trash2 aria-hidden /> {t('delete.action')}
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
        ) : leads.length === 0 ? (
          filtered ? (
            <EmptyState compact icon={Search} title={t('empty.noMatch.title')} description={t('empty.noMatch.description')} />
          ) : source === 'form' ? (
            <EmptyState
              icon={ClipboardList}
              title={t('empty.noForm.title')}
              description={t('empty.noForm.description')}
              action={
                <Link href="/forms" className={buttonVariants({ variant: 'outline' })}>
                  {t('empty.noForm.action')}
                </Link>
              }
            />
          ) : source === 'manual' ? (
            <EmptyState
              icon={Plus}
              title={t('empty.noManual.title')}
              description={t('empty.noManual.description')}
              action={addButton('outline') ?? undefined}
            />
          ) : (
            <EmptyState
              icon={Magnet}
              title={t('empty.noLeads.title')}
              description={t('empty.noLeads.description')}
              action={
                data.canManage || data.canEdit ? (
                  <div className="flex flex-wrap justify-center gap-2">
                    {data.canManage && data.pages.length > 0 ? (
                      <Button variant="outline" onClick={backfill} disabled={busy || backfilling}>
                        <History aria-hidden /> {t('backfill.action')}
                      </Button>
                    ) : null}
                    {addButton('outline')}
                  </div>
                ) : undefined
              }
            />
          )
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                {data.canEdit ? (
                  <TableHead className="w-10 pl-4">
                    <Checkbox
                      checked={allChecked}
                      indeterminate={someChecked && !allChecked}
                      onCheckedChange={(v) => setSelected(v ? new Set(leads.map((l) => l.id)) : new Set())}
                      aria-label={t('bulk.selectAll')}
                    />
                  </TableHead>
                ) : null}
                <TableHead className={cn(!data.canEdit && 'pl-4')}>{t('table.lead')}</TableHead>
                <TableHead className="pr-4 sm:pr-2">{t('table.status')}</TableHead>
                <TableHead className="hidden md:table-cell">{t('table.form')}</TableHead>
                <TableHead className="hidden lg:table-cell">{t('table.campaign')}</TableHead>
                <TableHead className="hidden xl:table-cell">{t('table.platform')}</TableHead>
                <TableHead className="hidden xl:table-cell">{t('table.assigned')}</TableHead>
                <TableHead className="hidden w-12 text-center md:table-cell">{t('table.autoMessage')}</TableHead>
                <TableHead className="hidden pr-4 text-right sm:table-cell">{t('table.received')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {leads.map((l) => (
                <TableRow
                  key={l.id}
                  data-state={selected.has(l.id) ? 'selected' : undefined}
                  className="cursor-pointer"
                  onClick={() => setParams({ lead: l.id })}
                >
                  {data.canEdit ? (
                    <TableCell className="pl-4" onClick={(e) => e.stopPropagation()}>
                      <Checkbox
                        checked={selected.has(l.id)}
                        onCheckedChange={(v) =>
                          setSelected((s) => {
                            const next = new Set(s)
                            if (v) next.add(l.id)
                            else next.delete(l.id)
                            return next
                          })
                        }
                        aria-label={t('bulk.select', { name: l.full_name ?? l.phone ?? l.email ?? t('noName') })}
                      />
                    </TableCell>
                  ) : null}
                  <TableCell className={cn('max-w-[11rem] sm:max-w-[16rem] 2xl:max-w-[19rem]', !data.canEdit && 'pl-4')}>
                    <div className="flex min-w-0 items-center gap-2.5">
                      {/* Only where the table has room for it (all columns fit at 2xl). */}
                      <PersonAvatar name={l.full_name ?? l.phone ?? l.email} size="sm" className="hidden 2xl:inline-flex" />
                      <div className="min-w-0">
                        <button
                          type="button"
                          className="block max-w-full truncate text-left font-medium text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                          onClick={(e) => {
                            e.stopPropagation()
                            setParams({ lead: l.id })
                          }}
                        >
                          {l.full_name ?? l.phone ?? l.email ?? t('noName')}
                        </button>
                        <span className="block truncate text-xs text-muted-foreground">
                          {[l.phone ?? l.phone_raw, l.email].filter(Boolean).join(' · ') || t('noContactDetails')}
                        </span>
                      </div>
                    </div>
                  </TableCell>
                  <TableCell className="pr-4 sm:pr-2">
                    <LeadStatusBadge status={l.status} />
                    {/* Phones: the Received column is hidden, so the time sits here. */}
                    <time dateTime={l.created_time} className="mt-1 block text-xs whitespace-nowrap text-muted-foreground sm:hidden">
                      {format.relativeTime(new Date(l.created_time), now)}
                    </time>
                  </TableCell>
                  <TableCell className="hidden max-w-[12rem] truncate md:table-cell">
                    {l.source === 'manual' ? (
                      <span className="text-muted-foreground">{t('source.manual')}</span>
                    ) : (
                      <>
                        <span className="block truncate">{l.form_name ?? '—'}</span>
                        {l.source === 'website_form' ? (
                          <span className="block truncate text-xs text-muted-foreground">{t('source.website_form')}</span>
                        ) : null}
                      </>
                    )}
                  </TableCell>
                  <TableCell className="hidden max-w-[14rem] lg:table-cell">
                    <span className="block truncate">{l.campaign_name ?? (l.is_organic ? t('organic') : '—')}</span>
                    {l.ad_name ? <span className="block truncate text-xs text-muted-foreground">{l.ad_name}</span> : null}
                  </TableCell>
                  <TableCell className="hidden whitespace-nowrap text-muted-foreground xl:table-cell">
                    {l.platform ? (t.has(`platform.${l.platform}`) ? t(`platform.${l.platform}`) : l.platform) : '—'}
                  </TableCell>
                  <TableCell className="hidden truncate xl:table-cell">
                    {l.assigned_to ? (memberName.get(l.assigned_to) ?? '—') : <span className="text-muted-foreground">{t('unassigned')}</span>}
                  </TableCell>
                  <TableCell className="hidden text-center md:table-cell" onClick={(e) => e.stopPropagation()}>
                    <AutoMessageStatusIcon status={l.auto_message_status} error={l.auto_message_error} />
                  </TableCell>
                  <TableCell className="hidden pr-4 text-right whitespace-nowrap text-muted-foreground sm:table-cell">
                    <time dateTime={l.created_time} title={format.dateTime(new Date(l.created_time), { dateStyle: 'medium', timeStyle: 'short' })}>
                      {format.relativeTime(new Date(l.created_time), now)}
                    </time>
                  </TableCell>
                </TableRow>
              ))}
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

      <LeadDrawer
        leadId={openLead}
        members={data?.members ?? []}
        tags={data?.tags ?? []}
        canCreateTags={data?.canCreateTags ?? false}
        onTagCreated={() => void load()}
        onClose={() => setParams({ lead: null })}
        onChange={async (id, patch) => update([id], patch)}
        canDelete={Boolean(data?.canManage)}
        onDelete={async (id) => {
          if (await deleteLeads([id])) setParams({ lead: null })
        }}
      />
      {addDialog}
    </div>
  )
}
