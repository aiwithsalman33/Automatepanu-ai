'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import {
  AlertCircle,
  ArrowRight,
  Bot,
  Cpu,
  Hand,
  Loader2,
  MessageSquareText,
  SlidersHorizontal,
  UserRound,
  X,
  Zap,
} from 'lucide-react';

import { useAuth } from '@/hooks/use-auth';
import { canEditSettings } from '@/lib/auth/roles';
import { invalidateAiAccountStatus } from '@/lib/ai/account-status-cache';
import type { AiProvider } from '@/lib/ai/types';
import {
  MAX_AGENT_NAME_LENGTH,
  MAX_TRIGGER_KEYWORDS,
  MAX_TRIGGER_KEYWORD_LENGTH,
  type AiTriggerMode,
} from '@/lib/ai/trigger';
import type { AccountMember } from '@/types';
import { fetchAccountMembers, memberLabel } from '@/lib/account/members';
import { cn } from '@/lib/utils';
import { Button, buttonVariants } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { IconTile } from '@/components/ui/icon-tile';
import { Input } from '@/components/ui/input';
import { SectionCardHeader } from '@/components/ui/section-card-header';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { AiKnowledgeCard } from '@/components/settings/ai-knowledge';
import { PROVIDER_LABEL } from '@/components/settings/ai-model-settings';
import { AgentTestPhone } from './agent-test-phone';

const MODEL_SETTINGS_HREF = '/settings?tab=ai-model';
// Select items can't use an empty value; this one means "the queue".
const HANDOFF_QUEUE = '__queue__';

interface AgentForm {
  agentName: string;
  systemPrompt: string;
  isActive: boolean;
  autoReplyEnabled: boolean;
  maxPerConversation: number;
  handoffAgentId: string;
  triggerMode: AiTriggerMode;
  triggerKeywords: string[];
}

const EMPTY_FORM: AgentForm = {
  agentName: '',
  systemPrompt: '',
  isActive: false,
  autoReplyEnabled: false,
  maxPerConversation: 3,
  handoffAgentId: '',
  triggerMode: 'any',
  triggerKeywords: [],
};

interface ModelInfo {
  provider: AiProvider;
  model: string;
  hasEmbeddingsKey: boolean;
}

function sameForm(a: AgentForm, b: AgentForm): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** Small uppercase label above a field, as on the reference forms. */
function FieldLabel({ htmlFor, id, children }: { htmlFor?: string; id?: string; children: ReactNode }) {
  return (
    <label
      id={id}
      htmlFor={htmlFor}
      className="mb-1.5 block text-[11px] font-semibold tracking-[0.06em] text-muted-foreground uppercase"
    >
      {children}
    </label>
  );
}

function SwitchRow({
  id,
  title,
  description,
  checked,
  onChange,
  disabled,
}: {
  id: string;
  title: string;
  description: string;
  checked: boolean;
  onChange: (v: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <div className="flex items-center justify-between gap-4 rounded-lg border border-border bg-card-2/60 p-3">
      <div className="min-w-0">
        <label htmlFor={id} className="text-sm font-medium text-foreground">
          {title}
        </label>
        <p className="text-xs text-muted-foreground">{description}</p>
      </div>
      <Switch id={id} checked={checked} onCheckedChange={onChange} disabled={disabled} />
    </div>
  );
}

/** Keyword chips with a text box: Enter or comma adds, × removes. */
function KeywordInput({
  value,
  onChange,
  disabled,
  labelledBy,
}: {
  value: string[];
  onChange: (next: string[]) => void;
  disabled?: boolean;
  labelledBy: string;
}) {
  const t = useTranslations('Agents.studio');
  const [draft, setDraft] = useState('');

  const add = (raw: string) => {
    const k = raw.trim().toLowerCase().slice(0, MAX_TRIGGER_KEYWORD_LENGTH);
    if (!k || value.includes(k) || value.length >= MAX_TRIGGER_KEYWORDS) return;
    onChange([...value, k]);
  };

  return (
    <div
      className={cn(
        'flex min-h-10 flex-wrap items-center gap-1.5 rounded-lg border border-input bg-card px-2 py-1.5 focus-within:ring-2 focus-within:ring-ring',
        disabled && 'opacity-60',
      )}
    >
      {value.map((k) => (
        <span
          key={k}
          className="inline-flex items-center gap-1 rounded-md bg-primary-soft px-2 py-0.5 text-xs font-medium text-primary-soft-foreground"
        >
          {k}
          {!disabled ? (
            <button
              type="button"
              onClick={() => onChange(value.filter((x) => x !== k))}
              aria-label={t('removeKeyword', { keyword: k })}
              className="rounded-sm hover:bg-primary-soft-2"
            >
              <X className="size-3" aria-hidden />
            </button>
          ) : null}
        </span>
      ))}
      <input
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ',') {
            e.preventDefault();
            add(draft);
            setDraft('');
          } else if (e.key === 'Backspace' && !draft && value.length > 0) {
            onChange(value.slice(0, -1));
          }
        }}
        onBlur={() => {
          if (draft.trim()) {
            add(draft);
            setDraft('');
          }
        }}
        disabled={disabled || value.length >= MAX_TRIGGER_KEYWORDS}
        placeholder={value.length === 0 ? t('keywordsPlaceholder') : ''}
        aria-labelledby={labelledBy}
        className="h-7 min-w-32 flex-1 bg-transparent px-1 text-sm outline-none placeholder:text-muted-foreground"
      />
    </div>
  );
}

/**
 * The AI agent page: one agent per workspace, set up as a stack of
 * section cards (status, identity, model, trigger, behaviour, hand-off,
 * knowledge) with a live test chat in a phone frame beside it.
 *
 * The model and keys live in Settings → AI model; this page only shows
 * which one is connected. Saving sends PATCH /api/ai/config, which
 * changes the agent's fields and never the key. Owners and admins edit;
 * agents can read and test; viewers can read.
 */
export function AgentStudio() {
  const t = useTranslations('Agents.studio');
  const { accountId, accountRole, profileLoading } = useAuth();
  const canEdit = accountRole ? canEditSettings(accountRole) : false;
  const canTest = !!accountRole && accountRole !== 'viewer';

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [model, setModel] = useState<ModelInfo | null>(null);
  const [saved, setSaved] = useState<AgentForm>(EMPTY_FORM);
  const [form, setForm] = useState<AgentForm>(EMPTY_FORM);
  const [members, setMembers] = useState<AccountMember[]>([]);
  const loadedAccountIdRef = useRef<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/ai/config', { cache: 'no-store' });
      const data = await res.json();
      if (!res.ok) {
        toast.error(data.error ?? t('loadFailed'));
        return;
      }
      if (!data.configured) {
        setModel(null);
        setSaved(EMPTY_FORM);
        setForm(EMPTY_FORM);
        return;
      }
      setModel({
        provider: data.provider,
        model: data.model,
        hasEmbeddingsKey: Boolean(data.has_embeddings_key),
      });
      const next: AgentForm = {
        agentName: data.agent_name ?? '',
        systemPrompt: data.system_prompt ?? '',
        isActive: Boolean(data.is_active),
        autoReplyEnabled: Boolean(data.auto_reply_enabled),
        maxPerConversation: data.auto_reply_max_per_conversation ?? 3,
        handoffAgentId: data.handoff_agent_id ?? '',
        triggerMode: data.trigger_mode ?? 'any',
        triggerKeywords: Array.isArray(data.trigger_keywords) ? data.trigger_keywords : [],
      };
      setSaved(next);
      setForm(next);
    } catch {
      toast.error(t('loadFailed'));
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    if (!accountId || loadedAccountIdRef.current === accountId) return;
    loadedAccountIdRef.current = accountId;
    void load();
    void fetchAccountMembers().then(setMembers);
  }, [accountId, load]);

  const dirty = useMemo(() => !sameForm(form, saved), [form, saved]);
  const set = <K extends keyof AgentForm>(key: K, value: AgentForm[K]) =>
    setForm((f) => ({ ...f, [key]: value }));

  const save = async () => {
    if (form.triggerMode === 'keyword' && form.triggerKeywords.length === 0) {
      toast.error(t('keywordsRequired'));
      return;
    }
    setSaving(true);
    try {
      const res = await fetch('/api/ai/config', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          agent_name: form.agentName.trim(),
          system_prompt: form.systemPrompt.trim() || null,
          is_active: form.isActive,
          auto_reply_enabled: form.autoReplyEnabled,
          auto_reply_max_per_conversation: form.maxPerConversation,
          handoff_agent_id: form.handoffAgentId || null,
          trigger_mode: form.triggerMode,
          trigger_keywords: form.triggerKeywords,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data.error ?? t('saveFailed'));
        return;
      }
      invalidateAiAccountStatus();
      toast.success(t('saved'));
      await load();
    } catch {
      toast.error(t('saveFailed'));
    } finally {
      setSaving(false);
    }
  };

  if (loading || profileLoading) {
    return (
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_340px]" aria-busy="true">
        <span className="sr-only">{t('loading')}</span>
        <div className="space-y-4">
          <Skeleton className="h-20 w-full rounded-xl" />
          <Skeleton className="h-44 w-full rounded-xl" />
          <Skeleton className="h-44 w-full rounded-xl" />
        </div>
        <Skeleton className="mx-auto h-[580px] w-[320px] rounded-[2.6rem]" />
      </div>
    );
  }

  const connected = model !== null;
  const disabled = !canEdit || !connected || saving;
  const providerName = (p: AiProvider) =>
    p === 'openai_compatible' ? t('providerCompatible') : PROVIDER_LABEL[p];

  const status: { label: string; tone: string } = !connected
    ? { label: t('statusNotSetUp'), tone: 'bg-zinc-100 text-zinc-600 ring-zinc-200' }
    : saved.isActive && saved.autoReplyEnabled
      ? { label: t('statusLive'), tone: 'bg-emerald-50 text-emerald-700 ring-emerald-100' }
      : saved.isActive
        ? { label: t('statusDraftsOnly'), tone: 'bg-sky-50 text-sky-700 ring-sky-100' }
        : { label: t('statusOff'), tone: 'bg-zinc-100 text-zinc-600 ring-zinc-200' };

  const triggerHint: Record<AiTriggerMode, string> = {
    any: t('triggerAnyHint'),
    new_conversation: t('triggerNewHint'),
    keyword: t('triggerKeywordHint'),
  };

  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_340px] lg:items-start">
      <div className="min-w-0 space-y-5">
        {!canEdit ? (
          <p className="rounded-lg border border-border bg-muted/40 px-3 py-2 text-sm text-muted-foreground">
            {t('adminOnly')}
          </p>
        ) : null}

        {/* Status */}
        <div className="flex flex-wrap items-center gap-4 rounded-xl bg-card p-4 shadow-card ring-1 ring-border">
          <span className="flex size-12 items-center justify-center rounded-xl bg-primary text-primary-foreground shadow-sm" aria-hidden>
            <Bot className="size-6" />
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="truncate text-base font-semibold text-foreground">
                {form.agentName.trim() || t('unnamed')}
              </h2>
              <span className={cn('inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset', status.tone)}>
                <span className="size-1.5 rounded-full bg-current" aria-hidden />
                {status.label}
              </span>
            </div>
            <p className="mt-0.5 text-sm text-muted-foreground">
              {connected ? t('statusLine', { model: model.model }) : t('statusLineOff')}
            </p>
          </div>
          <div className="flex items-center gap-2.5">
            <label htmlFor="agent-active" className="text-sm font-medium text-foreground">
              {t('assistantOn')}
            </label>
            <Switch
              id="agent-active"
              checked={form.isActive}
              onCheckedChange={(v) => set('isActive', v)}
              disabled={disabled}
            />
          </div>
        </div>

        {/* Identity */}
        <Card>
          <SectionCardHeader icon={UserRound} title={t('identity')} description={t('identityDesc')} />
          <CardContent className="grid gap-4 sm:grid-cols-2">
            <div>
              <FieldLabel htmlFor="agent-name">{t('name')}</FieldLabel>
              <Input
                id="agent-name"
                value={form.agentName}
                onChange={(e) => set('agentName', e.target.value)}
                maxLength={MAX_AGENT_NAME_LENGTH}
                placeholder={t('namePlaceholder')}
                disabled={disabled}
              />
            </div>
            <div>
              <FieldLabel id="agent-channel-label">{t('channel')}</FieldLabel>
              <div
                aria-labelledby="agent-channel-label"
                className="flex h-(--control-h) items-center gap-2 rounded-lg border border-input bg-card-2/60 px-3 text-sm text-foreground"
              >
                <MessageSquareText className="size-4 text-emerald-600" aria-hidden />
                WhatsApp
              </div>
            </div>
          </CardContent>
        </Card>

        {/* Model */}
        <Card>
          <SectionCardHeader icon={Cpu} tone="sky" title={t('model')} description={t('modelDesc')} />
          <CardContent>
            {connected ? (
              <div className="flex flex-wrap items-center gap-3 rounded-lg border border-border bg-card-2/60 p-3">
                <IconTile icon={Cpu} size="md" />
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-semibold text-foreground">{providerName(model.provider)}</p>
                  <p className="truncate font-mono text-xs text-muted-foreground">{model.model}</p>
                </div>
                <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-50 px-2 py-0.5 text-xs font-medium text-emerald-700 ring-1 ring-emerald-100 ring-inset">
                  <span className="size-1.5 rounded-full bg-emerald-500" aria-hidden />
                  {t('connected')}
                </span>
                {canEdit ? (
                  <Link href={MODEL_SETTINGS_HREF} className={buttonVariants({ variant: 'ghost', size: 'sm' })}>
                    {t('changeModel')} <ArrowRight className="ml-1 size-3.5" aria-hidden />
                  </Link>
                ) : null}
              </div>
            ) : (
              <div className="rounded-lg border border-dashed border-border bg-card-2/60 p-4">
                <p className="flex items-center gap-2 text-sm font-semibold text-foreground">
                  <AlertCircle className="size-4 text-amber-600" aria-hidden />
                  {t('noModel')}
                </p>
                <p className="mt-1 text-sm text-muted-foreground">
                  {canEdit ? t('noModelDesc') : t('noModelDescViewer')}
                </p>
                {canEdit ? (
                  <Link href={MODEL_SETTINGS_HREF} className={cn(buttonVariants({ size: 'sm' }), 'mt-3')}>
                    {t('connectModel')} <ArrowRight className="ml-1 size-3.5" aria-hidden />
                  </Link>
                ) : null}
              </div>
            )}
          </CardContent>
        </Card>

        {/* Trigger */}
        <Card>
          <SectionCardHeader icon={Zap} tone="amber" title={t('trigger')} description={t('triggerDesc')} />
          <CardContent className="space-y-4">
            <SwitchRow
              id="agent-autoreply"
              title={t('autoReply')}
              description={t('autoReplyDesc')}
              checked={form.autoReplyEnabled}
              onChange={(v) => set('autoReplyEnabled', v)}
              disabled={disabled || !form.isActive}
            />
            <div>
              <FieldLabel id="agent-trigger-label">{t('whenStart')}</FieldLabel>
              <SegmentedControl<AiTriggerMode>
                variant="chips"
                aria-labelledby="agent-trigger-label"
                value={form.triggerMode}
                onValueChange={(v) => set('triggerMode', v)}
                className="flex-wrap"
                options={[
                  { value: 'any', label: t('triggerAny'), disabled },
                  { value: 'new_conversation', label: t('triggerNew'), disabled },
                  { value: 'keyword', label: t('triggerKeyword'), disabled },
                ]}
              />
              <p className="mt-2 text-xs text-muted-foreground">{triggerHint[form.triggerMode]}</p>
            </div>
            {form.triggerMode === 'keyword' ? (
              <div>
                <FieldLabel id="agent-keywords-label">{t('keywords')}</FieldLabel>
                <KeywordInput
                  labelledBy="agent-keywords-label"
                  value={form.triggerKeywords}
                  onChange={(v) => set('triggerKeywords', v)}
                  disabled={disabled}
                />
                <p className="mt-1.5 text-xs text-muted-foreground">
                  {t('keywordsHint', { max: MAX_TRIGGER_KEYWORDS })}
                </p>
              </div>
            ) : null}
          </CardContent>
        </Card>

        {/* Behaviour */}
        <Card>
          <SectionCardHeader icon={SlidersHorizontal} tone="violet" title={t('behaviour')} description={t('behaviourDesc')} />
          <CardContent>
            <FieldLabel htmlFor="agent-prompt">{t('instructions')}</FieldLabel>
            <Textarea
              id="agent-prompt"
              value={form.systemPrompt}
              onChange={(e) => set('systemPrompt', e.target.value)}
              placeholder={t('instructionsPlaceholder')}
              rows={8}
              disabled={disabled}
              className="font-mono text-[13px] leading-relaxed"
            />
            <p className="mt-1.5 text-xs text-muted-foreground">{t('instructionsHint')}</p>
          </CardContent>
        </Card>

        {/* Hand-off */}
        <Card>
          <SectionCardHeader icon={Hand} tone="emerald" title={t('handoff')} description={t('handoffDesc')} />
          <CardContent className="grid gap-4 sm:grid-cols-[180px_minmax(0,1fr)]">
            <div>
              <FieldLabel htmlFor="agent-max">{t('maxReplies')}</FieldLabel>
              <Input
                id="agent-max"
                type="number"
                min={1}
                max={20}
                value={form.maxPerConversation}
                onChange={(e) =>
                  set('maxPerConversation', Math.min(20, Math.max(1, Number(e.target.value) || 1)))
                }
                disabled={disabled || !form.autoReplyEnabled}
              />
            </div>
            <div>
              <FieldLabel htmlFor="agent-handoff">{t('handoffTo')}</FieldLabel>
              <Select
                value={form.handoffAgentId || HANDOFF_QUEUE}
                onValueChange={(v) => set('handoffAgentId', !v || v === HANDOFF_QUEUE ? '' : String(v))}
                disabled={disabled || !form.autoReplyEnabled}
              >
                <SelectTrigger id="agent-handoff" className="w-full">
                  <SelectValue>
                    {(() => {
                      const m = form.handoffAgentId
                        ? members.find((x) => x.user_id === form.handoffAgentId)
                        : undefined;
                      return m ? memberLabel(m) : t('handoffQueue');
                    })()}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={HANDOFF_QUEUE}>{t('handoffQueue')}</SelectItem>
                  {members.map((m) => (
                    <SelectItem key={m.user_id} value={m.user_id}>
                      {memberLabel(m)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <p className="text-xs text-muted-foreground sm:col-span-2">{t('handoffHint')}</p>
          </CardContent>
        </Card>

        {/* Knowledge */}
        {connected ? (
          <AiKnowledgeCard accountId={accountId} canEdit={canEdit} hasEmbeddingsKey={model.hasEmbeddingsKey} />
        ) : null}

        {/* Save bar */}
        {canEdit && connected ? (
          <div
            className={cn(
              'flex items-center justify-between gap-3 rounded-xl bg-card/95 p-3 ring-1 ring-border',
              // Floats at the bottom of the screen only while there is
              // something to save.
              dirty && 'sticky bottom-4 z-10 shadow-pop backdrop-blur',
            )}
          >
            <p className="px-1 text-sm text-muted-foreground" aria-live="polite">
              {dirty ? t('unsaved') : t('allSaved')}
            </p>
            <div className="flex items-center gap-2">
              <Button variant="outline" onClick={() => setForm(saved)} disabled={!dirty || saving}>
                {t('discard')}
              </Button>
              <Button onClick={save} disabled={!dirty || saving}>
                {saving ? <Loader2 className="mr-2 size-4 animate-spin" /> : null}
                {t('save')}
              </Button>
            </div>
          </div>
        ) : null}
      </div>

      <div className="lg:sticky lg:top-[calc(var(--topbar-h)+1.5rem)]">
        <AgentTestPhone
          agentName={saved.agentName}
          ready={connected && canTest}
          stale={dirty}
          blockedReason={!connected ? t('phoneNoModel') : !canTest ? t('phoneViewer') : undefined}
        />
      </div>
    </div>
  );
}
