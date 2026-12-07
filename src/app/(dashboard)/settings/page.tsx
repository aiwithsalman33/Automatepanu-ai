'use client';

import { Suspense, useMemo, type ReactNode } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { ArrowLeft } from 'lucide-react';
import { PageHeader } from '@/components/layout/page-header';
import { cn } from '@/lib/utils';

import { useAuth } from '@/hooks/use-auth';
import { SettingsRail } from '@/components/settings/settings-rail';
import { SettingsOverview } from '@/components/settings/settings-overview';
import { ProfileForm } from '@/components/settings/profile-form';
import { SecurityPanel } from '@/components/settings/security-panel';
import { WhatsAppConfig } from '@/components/settings/whatsapp-config';
import { MetaAdsConfig } from '@/components/settings/meta-ads-config';
import { TemplateManager } from '@/components/settings/template-manager';
import { QuickRepliesManager } from '@/components/settings/quick-replies-manager';
import { FieldsAndTagsPanel } from '@/components/settings/fields-and-tags-panel';
import { DealsSettings } from '@/components/settings/deals-settings';
import { InboxSettings } from '@/components/settings/inbox-settings';
import { MembersTab } from '@/components/settings/members-tab';
import { AutoAssignSettings } from '@/components/settings/auto-assign-settings';
import { ApiKeysSettings } from '@/components/settings/api-keys-settings';
import { AiModelSettings } from '@/components/settings/ai-model-settings';
import {
  resolveSection,
  type SettingsSection,
} from '@/components/settings/settings-sections';

// `useSearchParams` opts this page out of static prerendering unless it
// sits under a Suspense boundary. Without one, the production build hits
// the "missing Suspense with CSR bailout" error and the whole page bails
// to client-side rendering — shipping a settings screen whose rail never
// wires up its click handlers. You land on the section the URL carried
// (the account-menu Settings link points at `?tab=whatsapp`) and can't
// navigate away. Mirror the login/signup split: a thin wrapper supplies
// the boundary; the inner component reads the query string.
export default function SettingsPage() {
  return (
    <Suspense fallback={null}>
      <SettingsPageInner />
    </Suspense>
  );
}

function SettingsPageInner() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { defaultCurrency } = useAuth();
  const t = useTranslations('Settings');

  // The URL (`?tab=`) is the single source of truth for the active
  // section — deep-linkable, and it keeps the existing links in the
  // app sidebar/header working. Legacy tab values (tags, custom-fields)
  // resolve onto their new home; unknown/empty → the Overview landing.
  const section = resolveSection(searchParams.get('tab'));
  // Phones: /settings is the section list; ?tab= opens one section.
  const hasTab = !!searchParams.get('tab');

  const go = (next: SettingsSection) => {
    const params = new URLSearchParams(searchParams.toString());
    params.set('tab', next);
    router.replace(`/settings?${params.toString()}`, { scroll: false });
  };

  // Cheap, fetch-free rail hints. The Overview landing carries the
  // full live status/counts; the rail just surfaces the two that are
  // already in context.
  const hints: Partial<Record<SettingsSection, ReactNode>> = useMemo(
    () => ({
      deals: defaultCurrency,
    }),
    [defaultCurrency],
  );

  const panel: Record<SettingsSection, ReactNode> = {
    overview: <SettingsOverview onSelect={go} />,
    profile: <ProfileForm />,
    security: <SecurityPanel />,
    whatsapp: <WhatsAppConfig />,
    meta: <MetaAdsConfig />,
    'ai-model': <AiModelSettings />,
    templates: <TemplateManager />,
    'quick-replies': <QuickRepliesManager />,
    fields: <FieldsAndTagsPanel />,
    inbox: <InboxSettings />,
    deals: <DealsSettings />,
    members: <MembersTab />,
    assignment: <AutoAssignSettings />,
    api: <ApiKeysSettings />,
  };

  return (
    <div className="space-y-5">
      <PageHeader description={t('pageDesc')} />

      <div className="grid gap-6 lg:grid-cols-[240px_minmax(0,1fr)] lg:items-start">
        <div className={cn(hasTab && 'max-lg:hidden')}>
          <SettingsRail active={section} onSelect={go} hints={hints} />
        </div>
        <div className={cn('min-w-0', !hasTab && 'max-lg:hidden')}>
          {hasTab ? (
            <button
              type="button"
              onClick={() => router.replace('/settings', { scroll: false })}
              className="mb-4 inline-flex min-h-11 items-center gap-2 rounded-xl px-2 text-sm font-medium text-primary-soft-foreground hover:bg-primary-soft lg:hidden"
            >
              <ArrowLeft className="size-4" aria-hidden />
              {t('allSettings')}
            </button>
          ) : null}
          {panel[section]}
        </div>
      </div>
    </div>
  );
}
