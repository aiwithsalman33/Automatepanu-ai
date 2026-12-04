'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { useFormatter, useTranslations } from 'next-intl';
import { AlertTriangle, CheckCircle2, Copy, Loader2, RefreshCw, Unplug } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { SettingsPanelHead } from './settings-panel-head';
import { SettingsChip } from './settings-chip';
import { LeadFormMapping } from './lead-form-mapping';

// ---- API shapes (no tokens ever reach the browser) -----------------

interface AdAccount {
  id: string;
  ad_account_id: string;
  name: string | null;
  currency: string | null;
  timezone_name: string | null;
  account_status: number | null;
  is_selected: boolean;
}

interface Page {
  id: string;
  page_id: string;
  name: string | null;
  tasks: string[];
  is_selected: boolean;
  leadgen_subscribed_at: string | null;
  last_error: string | null;
  canReadLeads: boolean;
}

interface ConnectionResponse {
  status: 'not_connected' | 'pending' | 'connected' | 'error' | 'disconnected';
  businessId: string | null;
  businessName: string | null;
  metaUserName: string | null;
  tokenType: 'system_user' | 'user' | null;
  tokenExpiresAt: string | null;
  missingScopes: { ads: string[]; leads: string[] };
  connectedAt: string | null;
  lastError: string | null;
  adAccounts: AdAccount[];
  pages: Page[];
  appId: string | null;
  hasAppSecret: boolean;
  webhookVerifyToken: string | null;
  canManage: boolean;
  selection?: { pageId: string; name: string | null; ok: boolean; message: string | null }[];
}

interface Health {
  state: 'not_connected' | 'healthy' | 'needs_attention' | 'broken' | 'unavailable';
  tokenValid: boolean | null;
  problems: string[];
  pagesUnsubscribed: { pageId: string; name: string | null }[];
}

interface MetaReason {
  detail?: string;
  code?: number | null;
  subcode?: number | null;
}

async function readJson<T>(res: Response): Promise<T & { error?: string; meta?: MetaReason }> {
  return (await res.json().catch(() => ({}))) as T & { error?: string; meta?: MetaReason };
}

/** Meta's own explanation and error code, e.g. "Error validating access token… (#190/463)". */
function metaReasonText(meta: MetaReason | undefined): string | null {
  if (!meta?.detail) return null;
  const code = meta.code ? ` (#${meta.code}${meta.subcode ? `/${meta.subcode}` : ''})` : '';
  return `${meta.detail}${code}`;
}

/**
 * Settings → Meta Ads & Leads.
 *
 * Owners/admins paste an access token from their own Meta app (and
 * optionally its app secret, for instant lead webhooks), then pick the ad
 * accounts to report on and the Pages to capture Lead Ads from. Everyone
 * else sees the state read-only. The token and secret are sent once and
 * never come back to the browser.
 */
export function MetaAdsConfig() {
  const t = useTranslations('Settings.meta');
  const format = useFormatter();
  const [data, setData] = useState<ConnectionResponse | null>(null);
  const [health, setHealth] = useState<Health | null>(null);
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [tokenInput, setTokenInput] = useState('');
  const [secretInput, setSecretInput] = useState('');
  const [busy, setBusy] = useState<'connect' | 'save' | 'disconnect' | 'health' | null>(null);
  const [selectedAds, setSelectedAds] = useState<Set<string>>(new Set());
  const [selectedPages, setSelectedPages] = useState<Set<string>>(new Set());
  const [pageErrors, setPageErrors] = useState<Record<string, string>>({});
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);

  const applyData = useCallback((next: ConnectionResponse) => {
    setData(next);
    setSelectedAds(new Set(next.adAccounts.filter((a) => a.is_selected).map((a) => a.ad_account_id)));
    setSelectedPages(new Set(next.pages.filter((p) => p.is_selected).map((p) => p.page_id)));
  }, []);

  const loadHealth = useCallback(async () => {
    setBusy((b) => b ?? 'health');
    try {
      const res = await fetch('/api/meta/health', { cache: 'no-store' });
      if (res.ok) setHealth(await res.json());
    } finally {
      setBusy((b) => (b === 'health' ? null : b));
    }
  }, []);

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/meta/connection', { cache: 'no-store' });
      const body = await readJson<ConnectionResponse>(res);
      if (!res.ok) throw new Error(body.error || t('loadFailed'));
      applyData(body);
      if (body.status !== 'not_connected') void loadHealth();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('loadFailed'));
    } finally {
      setLoading(false);
    }
  }, [applyData, loadHealth, t]);

  useEffect(() => {
    void load();
  }, [load]);

  const connect = async () => {
    setBusy('connect');
    try {
      const r = await fetch('/api/meta/connection', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ accessToken: tokenInput.trim(), appSecret: secretInput.trim() || null }),
      });
      const body = await readJson<ConnectionResponse>(r);
      if (!r.ok) {
        const reason = metaReasonText(body.meta);
        toast.error(
          body.error || t('connectFailed'),
          reason ? { description: t('metaSaid', { reason }), duration: 20000 } : undefined,
        );
        return;
      }
      applyData(body);
      setTokenInput('');
      setSecretInput('');
      setShowForm(false);
      toast.success(t('connectedToast'));
      void loadHealth();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('connectFailed'));
    } finally {
      setBusy(null);
    }
  };

  const copy = (value: string) => {
    void navigator.clipboard.writeText(value);
    toast.success(t('copied'));
  };

  const saveSelection = async () => {
    setBusy('save');
    setPageErrors({});
    try {
      const r = await fetch('/api/meta/assets', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ adAccountIds: [...selectedAds], pageIds: [...selectedPages] }),
      });
      const body = await readJson<ConnectionResponse>(r);
      if (!r.ok) throw new Error(body.error || t('saveFailed'));
      applyData(body);
      const failed = (body.selection ?? []).filter((s) => !s.ok);
      if (failed.length) {
        setPageErrors(Object.fromEntries(failed.map((f) => [f.pageId, f.message ?? t('saveFailed')])));
        toast.warning(t('someFailed', { count: failed.length }));
      } else {
        toast.success(t('savedToast'));
      }
      void loadHealth();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('saveFailed'));
    } finally {
      setBusy(null);
    }
  };

  const doDisconnect = async () => {
    setBusy('disconnect');
    try {
      const r = await fetch('/api/meta/connection', { method: 'DELETE' });
      const body = await readJson<{ unsubscribeFailures?: number }>(r);
      if (!r.ok) throw new Error(body.error || t('disconnectFailed'));
      setConfirmDisconnect(false);
      setHealth(null);
      toast.success(t('disconnectedToast'));
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('disconnectFailed'));
    } finally {
      setBusy(null);
    }
  };

  const dirty = useMemo(() => {
    if (!data) return false;
    const ads = new Set(data.adAccounts.filter((a) => a.is_selected).map((a) => a.ad_account_id));
    const pages = new Set(data.pages.filter((p) => p.is_selected).map((p) => p.page_id));
    const same = (a: Set<string>, b: Set<string>) => a.size === b.size && [...a].every((x) => b.has(x));
    return !same(ads, selectedAds) || !same(pages, selectedPages);
  }, [data, selectedAds, selectedPages]);

  const toggle = (set: Set<string>, setter: (s: Set<string>) => void, id: string, on: boolean) => {
    const next = new Set(set);
    if (on) next.add(id);
    else next.delete(id);
    setter(next);
  };

  if (loading) {
    return (
      <div className="space-y-4" aria-busy="true">
        <Skeleton className="h-6 w-56" />
        <Skeleton className="h-40 w-full" />
      </div>
    );
  }
  if (!data) return null;

  const connected = data.status !== 'not_connected' && data.status !== 'disconnected';
  const canManage = data.canManage;
  const webhookUrl = typeof window !== 'undefined' ? `${window.location.origin}/api/meta/leads/webhook` : '';

  const tokenForm = (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        void connect();
      }}
    >
      <div className="space-y-1.5">
        <Label htmlFor="meta-access-token">{t('tokenLabel')}</Label>
        <Input
          id="meta-access-token"
          type="password"
          autoComplete="off"
          spellCheck={false}
          value={tokenInput}
          onChange={(e) => setTokenInput(e.target.value)}
          placeholder="EAA…"
          className="font-mono text-sm"
        />
        <p className="text-xs text-muted-foreground">{t('tokenHint')}</p>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="meta-app-secret">{t('appSecretLabel')}</Label>
        <Input
          id="meta-app-secret"
          type="password"
          autoComplete="off"
          spellCheck={false}
          value={secretInput}
          onChange={(e) => setSecretInput(e.target.value)}
          placeholder={data.hasAppSecret ? t('appSecretSaved') : ''}
          className="font-mono text-sm"
        />
        <p className="text-xs text-muted-foreground">{t('appSecretHint')}</p>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" disabled={!tokenInput.trim() || busy !== null}>
          {busy === 'connect' ? <Loader2 className="size-4 animate-spin" aria-hidden /> : null}
          {connected ? t('updateToken') : t('connect')}
        </Button>
        {connected ? (
          <Button type="button" variant="ghost" onClick={() => setShowForm(false)} disabled={busy !== null}>
            {t('cancel')}
          </Button>
        ) : null}
        <p className="text-xs text-muted-foreground">{t('permissionsNote')}</p>
      </div>
    </form>
  );

  return (
    <div className="space-y-5">
      <SettingsPanelHead
        title={t('title')}
        description={t('description')}
        action={
          connected && canManage ? (
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" size="sm" onClick={() => setShowForm((v) => !v)} disabled={busy !== null}>
                <RefreshCw className="size-3.5" aria-hidden />
                {t('reconnect')}
              </Button>
              <Button variant="outline" size="sm" onClick={() => setConfirmDisconnect(true)} disabled={busy !== null}>
                <Unplug className="size-3.5" aria-hidden />
                {t('disconnect')}
              </Button>
            </div>
          ) : null
        }
      />

      {!connected ? (
        <Card>
          <CardHeader>
            <CardTitle>{t('connectTitle')}</CardTitle>
            <CardDescription>{t('connectBody')}</CardDescription>
          </CardHeader>
          <CardContent>
            {canManage ? tokenForm : <p className="text-sm text-muted-foreground">{t('askAdmin')}</p>}
          </CardContent>
        </Card>
      ) : (
        <>
          {canManage && showForm ? (
            <Card>
              <CardHeader>
                <CardTitle>{t('updateTitle')}</CardTitle>
                <CardDescription>{t('updateBody')}</CardDescription>
              </CardHeader>
              <CardContent>{tokenForm}</CardContent>
            </Card>
          ) : null}

          <Card>
            <CardHeader>
              <CardTitle className="flex flex-wrap items-center gap-2">
                {data.businessName ?? data.businessId ?? t('unnamedBusiness')}
                <HealthChip health={health} status={data.status} checking={busy === 'health'} />
              </CardTitle>
              <CardDescription>
                {[
                  data.metaUserName ? t('connectedAs', { name: data.metaUserName }) : null,
                  data.tokenType === 'user' && data.tokenExpiresAt
                    ? t('expiresOn', { date: format.dateTime(new Date(data.tokenExpiresAt), { dateStyle: 'medium' }) })
                    : data.tokenType === 'system_user'
                      ? t('systemUserToken')
                      : null,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              {health && health.problems.length ? (
                <ul className="space-y-1.5 text-sm">
                  {health.problems.map((p) => (
                    <li key={p} className="flex items-start gap-2 text-status-warning">
                      <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
                      <span>
                        {t(`problems.${p}` as 'problems.token_invalid')}
                        {p === 'page_unsubscribed' && health.pagesUnsubscribed.length
                          ? ` (${health.pagesUnsubscribed.map((x) => x.name ?? x.pageId).join(', ')})`
                          : null}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : null}
              {data.missingScopes.leads.length || data.missingScopes.ads.length ? (
                <p className="text-sm text-muted-foreground">
                  {t('missingScopes', { scopes: [...data.missingScopes.ads, ...data.missingScopes.leads].join(', ') })}
                </p>
              ) : null}
              <Button variant="ghost" size="sm" onClick={() => void loadHealth()} disabled={busy !== null}>
                {busy === 'health' ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : <RefreshCw className="size-3.5" aria-hidden />}
                {t('checkAgain')}
              </Button>
            </CardContent>
          </Card>

          <div className="grid gap-5 xl:grid-cols-2">
            <Card>
              <CardHeader>
                <CardTitle>{t('adAccountsTitle')}</CardTitle>
                <CardDescription>{t('adAccountsBody')}</CardDescription>
              </CardHeader>
              <CardContent>
                {data.adAccounts.length === 0 ? (
                  <p className="text-sm text-muted-foreground">{t('noAdAccounts')}</p>
                ) : (
                  <ul className="divide-y divide-border">
                    {data.adAccounts.map((a) => {
                      const id = `meta-ad-${a.ad_account_id}`;
                      return (
                        <li key={a.id} className="flex items-center gap-3 py-2.5">
                          <Checkbox
                            id={id}
                            checked={selectedAds.has(a.ad_account_id)}
                            disabled={!canManage || busy !== null}
                            onCheckedChange={(on) => toggle(selectedAds, setSelectedAds, a.ad_account_id, on === true)}
                          />
                          <label htmlFor={id} className="min-w-0 flex-1 cursor-pointer">
                            <span className="block truncate text-sm font-medium text-foreground">{a.name ?? a.ad_account_id}</span>
                            <span className="block truncate text-xs text-muted-foreground">
                              {[a.ad_account_id.replace(/^act_/, ''), a.currency, a.timezone_name].filter(Boolean).join(' · ')}
                            </span>
                          </label>
                          {a.account_status !== null && a.account_status !== 1 ? (
                            <SettingsChip variant="warn">{t('adAccountInactive')}</SettingsChip>
                          ) : null}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>{t('pagesTitle')}</CardTitle>
                <CardDescription>{t('pagesBody')}</CardDescription>
              </CardHeader>
              <CardContent>
                {data.pages.length === 0 ? (
                  <p className="text-sm text-muted-foreground">{t('noPages')}</p>
                ) : (
                  <ul className="divide-y divide-border">
                    {data.pages.map((p) => {
                      const id = `meta-page-${p.page_id}`;
                      const err = pageErrors[p.page_id] ?? (p.is_selected ? null : p.last_error ? t('pageLastError') : null);
                      return (
                        <li key={p.id} className="py-2.5">
                          <div className="flex items-center gap-3">
                            <Checkbox
                              id={id}
                              checked={selectedPages.has(p.page_id)}
                              disabled={!canManage || busy !== null}
                              onCheckedChange={(on) => toggle(selectedPages, setSelectedPages, p.page_id, on === true)}
                            />
                            <label htmlFor={id} className="min-w-0 flex-1 cursor-pointer">
                              <span className="block truncate text-sm font-medium text-foreground">{p.name ?? p.page_id}</span>
                              <span className="block truncate text-xs text-muted-foreground">{p.page_id}</span>
                            </label>
                            {p.is_selected && p.leadgen_subscribed_at ? (
                              <SettingsChip variant="ok">
                                <CheckCircle2 aria-hidden />
                                {t('receivingLeads')}
                              </SettingsChip>
                            ) : !p.canReadLeads ? (
                              <SettingsChip variant="warn">{t('needsAdvertise')}</SettingsChip>
                            ) : null}
                          </div>
                          {err ? <p className="mt-1.5 pl-7 text-xs text-status-critical">{err}</p> : null}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </CardContent>
            </Card>
          </div>

          {canManage ? (
            <div className="flex items-center justify-end gap-3">
              {dirty ? <span className="text-xs text-muted-foreground">{t('unsaved')}</span> : null}
              <Button onClick={() => void saveSelection()} disabled={!dirty || busy !== null}>
                {busy === 'save' ? <Loader2 className="size-4 animate-spin" aria-hidden /> : null}
                {t('saveSelection')}
              </Button>
            </div>
          ) : null}

          {canManage ? (
            <Card>
              <CardHeader>
                <CardTitle>{t('webhookTitle')}</CardTitle>
                <CardDescription>{data.hasAppSecret ? t('webhookBody') : t('webhookNeedsSecret')}</CardDescription>
              </CardHeader>
              {data.hasAppSecret && data.webhookVerifyToken ? (
                <CardContent className="space-y-3">
                  <CopyField id="meta-webhook-url" label={t('webhookUrl')} value={webhookUrl} onCopy={copy} copyLabel={t('copy')} />
                  <CopyField
                    id="meta-webhook-token"
                    label={t('webhookVerifyToken')}
                    value={data.webhookVerifyToken}
                    onCopy={copy}
                    copyLabel={t('copy')}
                  />
                  <p className="text-xs text-muted-foreground">{t('webhookSteps')}</p>
                </CardContent>
              ) : null}
            </Card>
          ) : null}

          <LeadFormMapping />
        </>
      )}

      <Dialog open={confirmDisconnect} onOpenChange={setConfirmDisconnect}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('disconnectTitle')}</DialogTitle>
            <DialogDescription>{t('disconnectBody')}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirmDisconnect(false)} disabled={busy === 'disconnect'}>
              {t('cancel')}
            </Button>
            <Button variant="destructive" onClick={() => void doDisconnect()} disabled={busy === 'disconnect'}>
              {busy === 'disconnect' ? <Loader2 className="size-4 animate-spin" aria-hidden /> : null}
              {t('disconnect')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function CopyField({
  id,
  label,
  value,
  onCopy,
  copyLabel,
}: {
  id: string;
  label: string;
  value: string;
  onCopy: (value: string) => void;
  copyLabel: string;
}) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      <div className="flex gap-2">
        <Input id={id} readOnly value={value} className="bg-muted font-mono text-sm text-muted-foreground" />
        <Button type="button" variant="outline" size="icon" onClick={() => onCopy(value)} aria-label={copyLabel} className="shrink-0">
          <Copy className="size-4" aria-hidden />
        </Button>
      </div>
    </div>
  );
}

function HealthChip({
  health,
  status,
  checking,
}: {
  health: Health | null;
  status: ConnectionResponse['status'];
  checking: boolean;
}) {
  const t = useTranslations('Settings.meta.health');
  if (checking && !health) return <SettingsChip variant="muted">{t('checking')}</SettingsChip>;
  if (!health) return status === 'pending' ? <SettingsChip variant="warn">{t('pickAssets')}</SettingsChip> : null;
  const variant = health.state === 'healthy' ? 'ok' : health.state === 'unavailable' ? 'muted' : 'warn';
  return <SettingsChip variant={variant}>{t(health.state)}</SettingsChip>;
}
