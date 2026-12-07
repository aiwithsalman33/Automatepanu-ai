'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { BarChart3, Bot } from 'lucide-react';

import { PageHeader } from '@/components/layout/page-header';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';
import { AgentStudio } from '@/components/agents/agent-studio';
import { AiUsageCard } from '@/components/agents/ai-usage';
import { useAuth } from '@/hooks/use-auth';
import { canEditSettings } from '@/lib/auth/roles';

type Tab = 'agent' | 'usage';

/**
 * AI agent: set up the workspace's agent (with a live test chat beside
 * the form) and, for admins, see token usage. The model and API key are
 * in Settings → AI model.
 */
export default function AgentsPage() {
  const t = useTranslations('Agents');
  const { accountRole } = useAuth();
  const canViewUsage = accountRole ? canEditSettings(accountRole) : false;
  const [tab, setTab] = useState<Tab>('agent');

  return (
    <div className="space-y-5">
      <PageHeader description={t('description')} />

      {canViewUsage ? (
        <Tabs value={tab} onValueChange={(v) => setTab(v as Tab)}>
          <TabsList>
            <TabsTrigger value="agent">
              <Bot className="mr-1.5 size-4" /> {t('tabAgent')}
            </TabsTrigger>
            <TabsTrigger value="usage">
              <BarChart3 className="mr-1.5 size-4" /> {t('tabUsage')}
            </TabsTrigger>
          </TabsList>
          <TabsContent value="agent" className="mt-5">
            <AgentStudio />
          </TabsContent>
          <TabsContent value="usage" className="mt-5">
            <AiUsageCard />
          </TabsContent>
        </Tabs>
      ) : (
        <AgentStudio />
      )}
    </div>
  );
}
