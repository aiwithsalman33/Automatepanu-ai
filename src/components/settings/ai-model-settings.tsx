'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import {
  ArrowRight,
  BookOpen,
  CheckCircle2,
  Cpu,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  Trash2,
} from 'lucide-react';

import { useAuth } from '@/hooks/use-auth';
import { canEditSettings } from '@/lib/auth/roles';
import { AI_PROVIDER_DEFAULT_MODEL } from '@/lib/ai/defaults';
import type { AiProvider } from '@/lib/ai/types';
import { invalidateAiAccountStatus } from '@/lib/ai/account-status-cache';
import { Button, buttonVariants } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { IconTile } from '@/components/ui/icon-tile';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { SectionCardHeader } from '@/components/ui/section-card-header';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { SettingsPanelHead } from './settings-panel-head';

const MASKED_KEY = '••••••••••••••••';

export const PROVIDER_LABEL: Record<Exclude<AiProvider, 'openai_compatible'>, string> = {
  openai: 'OpenAI',
  anthropic: 'Anthropic (Claude)',
};

const KEY_PLACEHOLDER: Record<AiProvider, string> = {
  openai: 'sk-...',
  anthropic: 'sk-ant-...',
  openai_compatible: 'your-api-key',
};

/**
 * Settings → AI model. The workspace's own LLM connection: provider,
 * model, API key (and base URL for OpenAI-compatible APIs), plus the
 * optional embeddings key for knowledge-base search. The AI agent, AI
 * drafts in the inbox and the knowledge base all use it. The agent's
 * behaviour lives on the AI agent page.
 *
 * Keys are sent to the server only when typed, validated with the
 * provider there, and stored encrypted; the page only ever sees a
 * `has_key` flag and shows a masked placeholder.
 */
export function AiModelSettings() {
  const { accountId, accountRole, profileLoading } = useAuth();
  const canEdit = accountRole ? canEditSettings(accountRole) : false;
  const t = useTranslations('Settings.aiConfig');

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [removing, setRemoving] = useState(false);

  const [configured, setConfigured] = useState(false);
  const [savedProvider, setSavedProvider] = useState<AiProvider | null>(null);
  const [savedModel, setSavedModel] = useState('');
  const [provider, setProvider] = useState<AiProvider>('openai');
  const [model, setModel] = useState(AI_PROVIDER_DEFAULT_MODEL.openai);
  const [baseUrl, setBaseUrl] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [keyEdited, setKeyEdited] = useState(false);
  const [showKey, setShowKey] = useState(false);
  const [hasStoredKey, setHasStoredKey] = useState(false);
  const [embeddingsKey, setEmbeddingsKey] = useState('');
  const [embeddingsKeyEdited, setEmbeddingsKeyEdited] = useState(false);
  const [hasStoredEmbeddingsKey, setHasStoredEmbeddingsKey] = useState(false);

  // Keyed on the account so an in-place account switch refetches.
  const loadedAccountIdRef = useRef<string | null>(null);

  const fetchConfig = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/ai/config', { cache: 'no-store' });
      const data = await res.json();
      if (!res.ok) {
        toast.error(data.error ?? t('loadFailed'));
        return;
      }
      setConfigured(Boolean(data.configured));
      if (data.configured) {
        setProvider(data.provider);
        setSavedProvider(data.provider);
        setModel(data.model);
        setSavedModel(data.model);
        setBaseUrl(data.base_url ?? '');
        setHasStoredKey(Boolean(data.has_key));
        setApiKey(data.has_key ? MASKED_KEY : '');
        setKeyEdited(false);
        setHasStoredEmbeddingsKey(Boolean(data.has_embeddings_key));
        setEmbeddingsKey(data.has_embeddings_key ? MASKED_KEY : '');
        setEmbeddingsKeyEdited(false);
      }
    } catch {
      toast.error(t('loadFailed'));
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    if (!accountId || loadedAccountIdRef.current === accountId) return;
    loadedAccountIdRef.current = accountId;
    void fetchConfig();
  }, [accountId, fetchConfig]);

  // Swap the model default when the provider changes, unless the user
  // typed a custom model.
  const handleProviderChange = (next: AiProvider) => {
    setProvider(next);
    const isDefaultModel =
      Object.values(AI_PROVIDER_DEFAULT_MODEL).includes(model) || model.trim() === '';
    if (isDefaultModel) setModel(next === 'openai_compatible' ? '' : AI_PROVIDER_DEFAULT_MODEL[next]);
  };

  const keyPayload = () => (keyEdited ? apiKey.trim() : undefined);
  // undefined = leave unchanged; '' typed = null (clear); text = set.
  const embeddingsKeyPayload = () =>
    embeddingsKeyEdited ? embeddingsKey.trim() || null : undefined;

  const handleTest = async () => {
    setTesting(true);
    try {
      const res = await fetch('/api/ai/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider,
          model: model.trim(),
          base_url: provider === 'openai_compatible' ? baseUrl.trim() : null,
          api_key: keyPayload(),
        }),
      });
      const data = await res.json();
      if (res.ok) toast.success(t('testSuccess'));
      else toast.error(data.error ?? t('testRejected'));
    } catch {
      toast.error(t('testNetworkError'));
    } finally {
      setTesting(false);
    }
  };

  const handleSave = async () => {
    if (!model.trim()) return void toast.error(t('missingModel'));
    if (provider === 'openai_compatible' && !baseUrl.trim()) {
      return void toast.error(t('missingBaseUrl'));
    }
    if (!configured && !keyEdited) return void toast.error(t('missingApiKey'));
    setSaving(true);
    try {
      // Model fields only: the agent's behaviour is saved from the AI
      // agent page and is left as it is.
      const res = await fetch('/api/ai/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider,
          model: model.trim(),
          base_url: provider === 'openai_compatible' ? baseUrl.trim() : null,
          api_key: keyPayload(),
          embeddings_api_key: embeddingsKeyPayload(),
        }),
      });
      const data = await res.json();
      if (res.ok) {
        invalidateAiAccountStatus();
        toast.success(t('modelSaved'));
        await fetchConfig();
      } else {
        toast.error(data.error ?? t('saveFailed'));
      }
    } catch {
      toast.error(t('saveFailed'));
    } finally {
      setSaving(false);
    }
  };

  const handleRemove = async () => {
    if (!window.confirm(t('removeConfirm'))) return;
    setRemoving(true);
    try {
      const res = await fetch('/api/ai/config', { method: 'DELETE' });
      if (res.ok) {
        invalidateAiAccountStatus();
        toast.success(t('removeSuccess'));
        setConfigured(false);
        setSavedProvider(null);
        setSavedModel('');
        setBaseUrl('');
        setHasStoredKey(false);
        setApiKey('');
        setKeyEdited(false);
        setHasStoredEmbeddingsKey(false);
        setEmbeddingsKey('');
        setEmbeddingsKeyEdited(false);
      } else {
        const data = await res.json();
        toast.error(data.error ?? t('removeFailed'));
      }
    } catch {
      toast.error(t('removeFailed'));
    } finally {
      setRemoving(false);
    }
  };

  if (loading || profileLoading) {
    return (
      <div className="space-y-4" aria-busy="true">
        <span className="sr-only">{t('loading')}</span>
        <Skeleton className="h-8 w-48" />
        <Skeleton className="h-20 w-full rounded-xl" />
        <Skeleton className="h-72 w-full rounded-xl" />
      </div>
    );
  }

  const disabled = !canEdit || saving;
  const providerName = (p: AiProvider) =>
    p === 'openai_compatible' ? t('providerOpenAiCompatible') : PROVIDER_LABEL[p];

  return (
    <div>
      <SettingsPanelHead title={t('modelTitle')} description={t('modelDescription')} />

      {!canEdit && (
        <p className="mb-4 rounded-lg border border-border bg-muted/40 px-3 py-2 text-sm text-muted-foreground">
          {t('adminOnlyConfig')}
        </p>
      )}

      <div className="space-y-5">
        {/* Connection status */}
        <div className="flex flex-wrap items-center gap-3 rounded-xl bg-card p-4 shadow-card ring-1 ring-border">
          <IconTile icon={Cpu} tone={configured ? 'indigo' : 'slate'} size="lg" />
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold text-foreground">
              {configured && savedProvider
                ? t('connectedTo', { provider: providerName(savedProvider), model: savedModel })
                : t('notConnected')}
            </p>
            <p className="text-xs text-muted-foreground">
              {configured ? t('connectedHint') : t('notConnectedHint')}
            </p>
          </div>
          {configured ? (
            <>
              <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-50 px-2.5 py-1 text-xs font-medium text-emerald-700 ring-1 ring-emerald-100 ring-inset">
                <span className="size-1.5 rounded-full bg-emerald-500" aria-hidden />
                {t('statusConnected')}
              </span>
              <Link href="/agents" className={buttonVariants({ variant: 'outline', size: 'sm' })}>
                {t('setUpAgent')} <ArrowRight className="ml-1 size-3.5" aria-hidden />
              </Link>
            </>
          ) : null}
        </div>

        <Card>
          <SectionCardHeader icon={KeyRound} title={t('providerAndKey')} description={t('encryptionNotice')} />
          <CardContent className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="ai-provider">{t('provider')}</Label>
                <Select
                  value={provider}
                  onValueChange={(v) => handleProviderChange(v as AiProvider)}
                  disabled={disabled}
                >
                  <SelectTrigger id="ai-provider" className="w-full">
                    <SelectValue>{providerName(provider)}</SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="openai">{PROVIDER_LABEL.openai}</SelectItem>
                    <SelectItem value="anthropic">{PROVIDER_LABEL.anthropic}</SelectItem>
                    <SelectItem value="openai_compatible">{t('providerOpenAiCompatible')}</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-2">
                <Label htmlFor="ai-model">{t('model')}</Label>
                <Input
                  id="ai-model"
                  value={model}
                  onChange={(e) => setModel(e.target.value)}
                  placeholder={AI_PROVIDER_DEFAULT_MODEL[provider]}
                  disabled={disabled}
                />
              </div>

              {provider === 'openai_compatible' && (
                <div className="space-y-2 sm:col-span-2">
                  <Label htmlFor="ai-base-url">{t('baseUrl')}</Label>
                  <Input
                    id="ai-base-url"
                    value={baseUrl}
                    onChange={(e) => setBaseUrl(e.target.value)}
                    placeholder="https://api.example.com/v1"
                    disabled={disabled}
                    autoComplete="off"
                  />
                  <p className="text-xs text-muted-foreground">{t('baseUrlHint')}</p>
                </div>
              )}
            </div>

            <div className="space-y-2">
              <Label htmlFor="ai-key">{t('apiKey')}</Label>
              <div className="flex gap-2">
                <div className="relative flex-1">
                  <Input
                    id="ai-key"
                    type={showKey ? 'text' : 'password'}
                    value={apiKey}
                    onChange={(e) => {
                      setApiKey(e.target.value);
                      setKeyEdited(true);
                    }}
                    onFocus={() => {
                      if (!keyEdited && hasStoredKey) {
                        setApiKey('');
                        setKeyEdited(true);
                      }
                    }}
                    placeholder={KEY_PLACEHOLDER[provider]}
                    disabled={disabled}
                    autoComplete="off"
                    className="pr-9"
                  />
                  <button
                    type="button"
                    onClick={() => setShowKey((s) => !s)}
                    aria-label={showKey ? t('hideKey') : t('showKey')}
                    className="absolute top-1/2 right-2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                  >
                    {showKey ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
                  </button>
                </div>
                <Button variant="outline" onClick={handleTest} disabled={disabled || testing}>
                  {testing ? (
                    <Loader2 className="mr-2 size-4 animate-spin" />
                  ) : (
                    <CheckCircle2 className="mr-2 size-4" />
                  )}
                  {t('testKey')}
                </Button>
              </div>
            </div>
          </CardContent>
        </Card>

        <Card>
          <SectionCardHeader
            icon={BookOpen}
            tone="emerald"
            title={t('knowledgeSearch')}
            description={t('knowledgeSearchDesc')}
          />
          <CardContent className="space-y-2">
            <Label htmlFor="ai-embeddings-key">
              {t('embeddingsKey')}{' '}
              <span className="font-normal text-muted-foreground">{t('optional')}</span>
            </Label>
            <Input
              id="ai-embeddings-key"
              type="password"
              value={embeddingsKey}
              onChange={(e) => {
                setEmbeddingsKey(e.target.value);
                setEmbeddingsKeyEdited(true);
              }}
              onFocus={() => {
                if (!embeddingsKeyEdited && hasStoredEmbeddingsKey) {
                  setEmbeddingsKey('');
                  setEmbeddingsKeyEdited(true);
                }
              }}
              placeholder="sk-... (OpenAI)"
              disabled={disabled}
              autoComplete="off"
            />
            <p className="text-xs text-muted-foreground">
              {t('embeddingsHint', {
                sameKeyText: provider === 'openai' ? t('sameKeyText') : '',
              })}
            </p>
          </CardContent>
        </Card>

        <div className="flex items-center justify-between gap-3">
          {configured ? (
            <Button
              variant="ghost"
              onClick={handleRemove}
              disabled={!canEdit || removing}
              className="text-destructive hover:text-destructive"
            >
              {removing ? <Loader2 className="mr-2 size-4 animate-spin" /> : <Trash2 className="mr-2 size-4" />}
              {t('remove')}
            </Button>
          ) : (
            <span />
          )}
          <Button onClick={handleSave} disabled={disabled}>
            {saving && <Loader2 className="mr-2 size-4 animate-spin" />}
            {configured ? t('save') : t('connect')}
          </Button>
        </div>
      </div>
    </div>
  );
}
