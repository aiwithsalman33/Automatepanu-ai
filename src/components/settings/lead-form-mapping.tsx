'use client';

import { useCallback, useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { ChevronDown, Loader2 } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { ErrorState } from '@/components/ui/error-state';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { customFieldId, FIELD_TARGETS, type FieldTarget } from '@/lib/meta/lead-fields';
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
 * Settings → Meta Ads & Leads → Lead form fields. The default country code
 * for numbers typed without one, and for each form where each question
 * lands in the CRM (name, email, phone, city, company, a contact custom
 * field, a custom answer, or ignored). Forms appear after their first lead or the first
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
  const [customFields, setCustomFields] = useState<{ id: string; name: string }[]>([]);
  const [countryCode, setCountryCode] = useState('');
  const [savedCountry, setSavedCountry] = useState<string | null>(null);
  const [savingCountry, setSavingCountry] = useState(false);

  const load = useCallback(async () => {
    setFailed(false);
    try {
      const res = await fetch('/api/meta/lead-forms', { cache: 'no-store' });
      if (!res.ok) throw new Error();
      const body = (await res.json()) as {
        forms: LeadForm[];
        canManage: boolean;
        customFields: { id: string; name: string }[];
        countryCode: string | null;
      };
      setForms(body.forms);
      setCanManage(body.canManage);
      setCustomFields(body.customFields ?? []);
      setSavedCountry(body.countryCode);
      setCountryCode(body.countryCode ?? '');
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

  const saveCountry = async () => {
    const value = countryCode.trim().replace(/^[+]/, '');
    if (value && !/^[1-9][0-9]{0,3}$/.test(value)) {
      toast.error(t('countryInvalid'));
      return;
    }
    setSavingCountry(true);
    try {
      const res = await fetch('/api/meta/lead-forms', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ countryCode: value || null }),
      });
      if (!res.ok) throw new Error();
      const body = (await res.json()) as { countryCode: string | null };
      setSavedCountry(body.countryCode);
      setCountryCode(body.countryCode ?? '');
      toast.success(t('countrySaved'));
    } catch {
      toast.error(t('saveFailed'));
    } finally {
      setSavingCountry(false);
    }
  };

  const targetLabel = (target: FieldTarget) => {
    const id = customFieldId(target);
    if (!id) return t(`targets.${target}`);
    return customFields.find((f) => f.id === id)?.name ?? t('targets.custom');
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('title')}</CardTitle>
        <CardDescription>{t('description')}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {forms ? (
          <div className="flex flex-wrap items-end gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="lead-country-code">{t('countryTitle')}</Label>
              <div className="flex items-center gap-2">
                <span className="text-sm text-muted-foreground" aria-hidden>
                  +
                </span>
                <Input
                  id="lead-country-code"
                  inputMode="numeric"
                  maxLength={5}
                  placeholder="91"
                  className="w-24"
                  value={countryCode}
                  disabled={!canManage}
                  onChange={(e) => setCountryCode(e.target.value)}
                  aria-describedby="lead-country-code-hint"
                />
                {canManage ? (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => void saveCountry()}
                    disabled={savingCountry || countryCode.trim().replace(/^[+]/, '') === (savedCountry ?? '')}
                  >
                    {savingCountry ? <Loader2 className="size-4 animate-spin" aria-hidden /> : null}
                    {t('countrySave')}
                  </Button>
                ) : null}
              </div>
              <p id="lead-country-code-hint" className="text-xs text-muted-foreground">
                {t('countryDescription')}
              </p>
            </div>
          </div>
        ) : null}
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
                                  <SelectValue>{targetLabel(value)}</SelectValue>
                                </SelectTrigger>
                                <SelectContent>
                                  {FIELD_TARGETS.map((target) => (
                                    <SelectItem key={target} value={target}>
                                      {t(`targets.${target}`)}
                                    </SelectItem>
                                  ))}
                                  {customFields.length > 0 ? (
                                    <>
                                      <SelectSeparator />
                                      <SelectGroup>
                                        <SelectLabel>{t('customFieldsGroup')}</SelectLabel>
                                        {customFields.map((f) => (
                                          <SelectItem key={f.id} value={`field:${f.id}`}>
                                            {f.name}
                                          </SelectItem>
                                        ))}
                                      </SelectGroup>
                                    </>
                                  ) : null}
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
