'use client';

import { useCallback, useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { ChevronDown, Loader2 } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { ErrorState } from '@/components/ui/error-state';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { FIELD_TARGETS, type FieldTarget } from '@/lib/meta/lead-fields';
import { cn } from '@/lib/utils';

interface FormQuestion {
  key: string;
  label: string | null;
  type: string | null;
  target: FieldTarget;
  isDefault: boolean;
}

interface LeadForm {
  formId: string;
  pageId: string;
  name: string | null;
  status: string | null;
  questions: FormQuestion[];
}

/**
 * Settings → Meta Ads & Leads → Lead form fields. For each form, where
 * each question lands in the CRM (name, email, phone, city, a custom
 * answer, or ignored). Forms appear after their first lead or the first
 * reconciliation; owners and admins can change the mapping.
 */
export function LeadFormMapping() {
  const t = useTranslations('Settings.meta.leadFields');
  const [forms, setForms] = useState<LeadForm[] | null>(null);
  const [canManage, setCanManage] = useState(false);
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const [draft, setDraft] = useState<Record<string, Record<string, FieldTarget>>>({});
  const [saving, setSaving] = useState<string | null>(null);

  const load = useCallback(async () => {
    setFailed(false);
    try {
      const res = await fetch('/api/meta/lead-forms', { cache: 'no-store' });
      if (!res.ok) throw new Error();
      const body = (await res.json()) as { forms: LeadForm[]; canManage: boolean };
      setForms(body.forms);
      setCanManage(body.canManage);
    } catch {
      setFailed(true);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const save = async (form: LeadForm) => {
    setSaving(form.formId);
    const mapping = Object.fromEntries(
      form.questions.map((q) => [q.key, draft[form.formId]?.[q.key] ?? q.target]),
    );
    try {
      const res = await fetch('/api/meta/lead-forms', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ formId: form.formId, mapping }),
      });
      if (!res.ok) throw new Error();
      toast.success(t('saved'));
      setDraft((d) => {
        const next = { ...d };
        delete next[form.formId];
        return next;
      });
      await load();
    } catch {
      toast.error(t('saveFailed'));
    } finally {
      setSaving(null);
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('title')}</CardTitle>
        <CardDescription>{t('description')}</CardDescription>
      </CardHeader>
      <CardContent>
        {failed ? (
          <ErrorState compact onRetry={() => void load()} />
        ) : !forms ? (
          <Skeleton className="h-12 w-full" />
        ) : forms.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('empty')}</p>
        ) : (
          <ul className="divide-y divide-border rounded-xl border border-border">
            {forms.map((form) => {
              const expanded = open === form.formId;
              const dirty = Boolean(draft[form.formId] && Object.keys(draft[form.formId]).length);
              return (
                <li key={form.formId}>
                  <button
                    type="button"
                    data-focus-inset
                    aria-expanded={expanded}
                    onClick={() => setOpen(expanded ? null : form.formId)}
                    className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-muted/60"
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium">{form.name ?? form.formId}</span>
                      <span className="block text-xs text-muted-foreground">
                        {t('questions', { count: form.questions.length })}
                        {form.status && form.status !== 'ACTIVE' ? ` · ${form.status.toLowerCase()}` : ''}
                      </span>
                    </span>
                    <ChevronDown className={cn('size-4 text-muted-foreground transition-transform', expanded && 'rotate-180')} aria-hidden />
                  </button>
                  {expanded ? (
                    <div className="space-y-2 px-4 pb-4">
                      {form.questions.length === 0 ? (
                        <p className="text-sm text-muted-foreground">{t('noQuestions')}</p>
                      ) : (
                        form.questions.map((q) => {
                          const value = draft[form.formId]?.[q.key] ?? q.target;
                          return (
                            <div key={q.key} className="grid grid-cols-1 items-center gap-2 sm:grid-cols-[1fr_12rem]">
                              <div className="min-w-0">
                                <span className="block truncate text-sm">{q.label ?? q.key}</span>
                                <span className="block truncate font-mono text-xs text-muted-foreground">{q.key}</span>
                              </div>
                              <Select
                                value={value}
                                disabled={!canManage}
                                onValueChange={(v) =>
                                  v &&
                                  setDraft((d) => ({
                                    ...d,
                                    [form.formId]: { ...d[form.formId], [q.key]: v as FieldTarget },
                                  }))
                                }
                              >
                                <SelectTrigger className="w-44" aria-label={t('targetFor', { question: q.label ?? q.key })}>
                                  <SelectValue>{t(`targets.${value}`)}</SelectValue>
                                </SelectTrigger>
                                <SelectContent>
                                  {FIELD_TARGETS.map((target) => (
                                    <SelectItem key={target} value={target}>
                                      {t(`targets.${target}`)}
                                    </SelectItem>
                                  ))}
                                </SelectContent>
                              </Select>
                            </div>
                          );
                        })
                      )}
                      {canManage && form.questions.length > 0 ? (
                        <div className="flex items-center justify-end gap-3 pt-2">
                          <span className="text-xs text-muted-foreground">{t('appliesToNew')}</span>
                          <Button size="sm" onClick={() => void save(form)} disabled={!dirty || saving !== null}>
                            {saving === form.formId ? <Loader2 className="size-4 animate-spin" aria-hidden /> : null}
                            {t('save')}
                          </Button>
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
