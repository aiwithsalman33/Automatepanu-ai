'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { Loader2, Magnet, Minus, Plus, Users } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { ErrorState } from '@/components/ui/error-state';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import { cn } from '@/lib/utils';
import {
  ASSIGNMENT_SCOPES,
  MAX_WEIGHT,
  type AssignableMember,
  type AssignmentScope,
  type AssignmentSettings,
} from '@/lib/assignment/rules';
import { SettingsPanelHead } from './settings-panel-head';

interface Draft {
  enabled: boolean;
  /** userId → share (0–10), for every assignable member. */
  weights: Record<string, number>;
}

type Drafts = Record<AssignmentScope, Draft>;

const ICON: Record<AssignmentScope, typeof Users> = { leads: Magnet, contacts: Users };

/**
 * Settings → Auto-assign. For leads (Meta and manual) and for contacts:
 * a switch, and a number per teammate for their share of the rotation.
 * Admins and owners edit; everyone else sees the setup read-only.
 */
export function AutoAssignSettings() {
  const t = useTranslations('Settings.assignment');
  const [members, setMembers] = useState<AssignableMember[] | null>(null);
  const [saved, setSaved] = useState<Drafts | null>(null);
  const [draft, setDraft] = useState<Drafts | null>(null);
  const [canEdit, setCanEdit] = useState(false);
  const [failed, setFailed] = useState(false);
  const [saving, setSaving] = useState(false);

  const toDrafts = useCallback((settings: AssignmentSettings, people: AssignableMember[]): Drafts => {
    const out = {} as Drafts;
    for (const scope of ASSIGNMENT_SCOPES) {
      const rule = settings[scope];
      const byUser = new Map(rule.shares.map((s) => [s.userId, s.weight]));
      // Never set up: everyone takes an equal turn. Set up: whoever has no share is left out.
      const fallback = rule.shares.length === 0 ? 1 : 0;
      out[scope] = {
        enabled: rule.enabled,
        weights: Object.fromEntries(people.map((m) => [m.userId, byUser.get(m.userId) ?? fallback])),
      };
    }
    return out;
  }, []);

  const load = useCallback(async () => {
    setFailed(false);
    try {
      const res = await fetch('/api/settings/assignment', { cache: 'no-store' });
      if (!res.ok) throw new Error(String(res.status));
      const body = (await res.json()) as { settings: AssignmentSettings; members: AssignableMember[]; canEdit: boolean };
      const drafts = toDrafts(body.settings, body.members);
      setMembers(body.members);
      setSaved(drafts);
      setDraft(drafts);
      setCanEdit(body.canEdit);
    } catch {
      setFailed(true);
    }
  }, [toDrafts]);

  useEffect(() => {
    void load();
  }, [load]);

  const dirty = useMemo(() => JSON.stringify(saved) !== JSON.stringify(draft), [saved, draft]);

  const setScope = (scope: AssignmentScope, patch: Partial<Draft>) =>
    setDraft((d) => (d ? { ...d, [scope]: { ...d[scope], ...patch } } : d));
  const setWeight = (scope: AssignmentScope, userId: string, value: number) => {
    const weight = Math.max(0, Math.min(MAX_WEIGHT, Number.isFinite(value) ? Math.round(value) : 0));
    setDraft((d) => (d ? { ...d, [scope]: { ...d[scope], weights: { ...d[scope].weights, [userId]: weight } } } : d));
  };

  const save = async () => {
    if (!draft || !members) return;
    for (const scope of ASSIGNMENT_SCOPES) {
      if (draft[scope].enabled && !Object.values(draft[scope].weights).some((w) => w > 0)) {
        toast.error(t('noOneInRotation', { scope: t(`${scope}.title`) }));
        return;
      }
    }
    setSaving(true);
    try {
      const body = Object.fromEntries(
        ASSIGNMENT_SCOPES.map((scope) => [
          scope,
          {
            enabled: draft[scope].enabled,
            shares: members.map((m) => ({ userId: m.userId, weight: draft[scope].weights[m.userId] ?? 0 })),
          },
        ]),
      );
      const res = await fetch('/api/settings/assignment', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const out = (await res.json().catch(() => ({}))) as { settings?: AssignmentSettings; error?: string };
      if (!res.ok || !out.settings) throw new Error(out.error);
      const drafts = toDrafts(out.settings, members);
      setSaved(drafts);
      setDraft(drafts);
      toast.success(t('saved'));
    } catch (err) {
      toast.error(err instanceof Error && err.message ? err.message : t('saveFailed'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="max-w-3xl animate-in fade-in-50 duration-200">
      <SettingsPanelHead
        title={t('title')}
        description={t('description')}
        action={
          canEdit && draft ? (
            <Button onClick={save} disabled={!dirty || saving}>
              {saving ? <Loader2 className="animate-spin" aria-hidden /> : null}
              {t('save')}
            </Button>
          ) : null
        }
      />

      {failed ? (
        <ErrorState onRetry={() => void load()} />
      ) : !draft || !members ? (
        <div className="space-y-4">
          <Skeleton className="h-48 w-full rounded-2xl" />
          <Skeleton className="h-48 w-full rounded-2xl" />
        </div>
      ) : (
        <div className="space-y-4">
          {!canEdit ? <p className="text-sm text-muted-foreground">{t('readOnly')}</p> : null}
          {ASSIGNMENT_SCOPES.map((scope) => (
            <ScopeCard
              key={scope}
              scope={scope}
              draft={draft[scope]}
              members={members}
              canEdit={canEdit}
              onToggle={(enabled) => setScope(scope, { enabled })}
              onWeight={(userId, w) => setWeight(scope, userId, w)}
            />
          ))}
          <p className="text-xs text-muted-foreground">{t('workflowHint')}</p>
        </div>
      )}
    </section>
  );
}

function ScopeCard({
  scope,
  draft,
  members,
  canEdit,
  onToggle,
  onWeight,
}: {
  scope: AssignmentScope;
  draft: Draft;
  members: AssignableMember[];
  canEdit: boolean;
  onToggle: (enabled: boolean) => void;
  onWeight: (userId: string, weight: number) => void;
}) {
  const t = useTranslations('Settings.assignment');
  const Icon = ICON[scope];
  const total = members.reduce((sum, m) => sum + (draft.weights[m.userId] ?? 0), 0);
  const switchId = `auto-assign-${scope}`;

  return (
    <Card className={cn('rounded-2xl', !draft.enabled && 'opacity-90')}>
      <CardHeader className="flex flex-row items-start justify-between gap-4">
        <div className="min-w-0 space-y-1">
          <CardTitle className="flex items-center gap-2 text-foreground">
            <Icon className="size-4 text-primary" aria-hidden />
            {t(`${scope}.title`)}
          </CardTitle>
          <CardDescription>{t(`${scope}.description`)}</CardDescription>
        </div>
        <label htmlFor={switchId} className="flex shrink-0 items-center gap-2 text-sm font-medium text-foreground">
          {draft.enabled ? t('on') : t('off')}
          <Switch id={switchId} checked={draft.enabled} onCheckedChange={(v) => onToggle(Boolean(v))} disabled={!canEdit} />
        </label>
      </CardHeader>
      <CardContent className="space-y-3">
        {members.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('noMembers')}</p>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs text-muted-foreground">
                <th className="pb-2 font-medium">{t('member')}</th>
                <th className="w-40 pb-2 font-medium">{t('share')}</th>
                <th className="w-28 pb-2 text-right font-medium">{t('gets')}</th>
              </tr>
            </thead>
            <tbody>
              {members.map((m) => {
                const w = draft.weights[m.userId] ?? 0;
                const name = m.name ?? t('unnamedMember');
                return (
                  <tr key={m.userId} className="border-t border-border">
                    <td className="py-2 pr-2">
                      <span className="font-medium text-foreground">{name}</span>
                      <span className="ml-2 text-xs text-muted-foreground">{t(`roles.${m.role}`)}</span>
                    </td>
                    <td className="py-2">
                      <div className="flex items-center gap-1">
                        <Button
                          type="button"
                          variant="outline"
                          size="icon-sm"
                          onClick={() => onWeight(m.userId, w - 1)}
                          disabled={!canEdit || w <= 0}
                          aria-label={t('less', { name })}
                        >
                          <Minus aria-hidden />
                        </Button>
                        <Input
                          type="number"
                          inputMode="numeric"
                          min={0}
                          max={MAX_WEIGHT}
                          step={1}
                          value={w}
                          onChange={(e) => onWeight(m.userId, Number(e.target.value))}
                          disabled={!canEdit}
                          aria-label={t('shareOf', { name })}
                          className="h-8 w-14 text-center tabular-nums"
                        />
                        <Button
                          type="button"
                          variant="outline"
                          size="icon-sm"
                          onClick={() => onWeight(m.userId, w + 1)}
                          disabled={!canEdit || w >= MAX_WEIGHT}
                          aria-label={t('more', { name })}
                        >
                          <Plus aria-hidden />
                        </Button>
                      </div>
                    </td>
                    <td className="py-2 text-right tabular-nums">
                      {w === 0 || total === 0 ? (
                        <span className="text-muted-foreground">{t('leftOut')}</span>
                      ) : (
                        <span className="text-foreground">{t('percent', { value: Math.round((w / total) * 100) })}</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
        <p className="text-xs text-muted-foreground">{t('shareHint')}</p>
      </CardContent>
    </Card>
  );
}
