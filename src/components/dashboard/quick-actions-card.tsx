'use client'

import Link from 'next/link'
import { ChevronRight, Kanban, Megaphone, User, Zap } from 'lucide-react'
import { useTranslations } from 'next-intl'

import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { IconTile, type IconTileTone } from '@/components/ui/icon-tile'
import { useCan } from '@/hooks/use-can'

/**
 * Home shortcuts to the create flows the "+ New" menu also opens
 * (contacts and deals read `?new=1`; broadcasts and automations have
 * /new routes). Hidden for roles that can't create (send-messages).
 */
export function QuickActionsCard() {
  const t = useTranslations('Dashboard.overview.quickActions')
  const canCreate = useCan('send-messages')
  if (!canCreate) return null

  const items: { href: string; label: string; icon: typeof User; tone: IconTileTone }[] = [
    { href: '/contacts?new=1', label: t('contact'), icon: User, tone: 'indigo' },
    { href: '/broadcasts/new', label: t('broadcast'), icon: Megaphone, tone: 'violet' },
    { href: '/automations/new', label: t('automation'), icon: Zap, tone: 'amber' },
    { href: '/pipelines?new=1', label: t('deal'), icon: Kanban, tone: 'emerald' },
  ]

  return (
    <Card className="rounded-2xl">
      <CardHeader>
        <CardTitle className="font-semibold">{t('title')}</CardTitle>
      </CardHeader>
      <CardContent>
        <ul className="space-y-2">
          {items.map(({ href, label, icon, tone }) => (
            <li key={href}>
              <Link
                href={href}
                className="group flex items-center gap-3 rounded-lg border border-border px-3 py-2.5 text-sm font-medium text-foreground transition-colors hover:border-primary/40 hover:bg-primary-soft/40 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
              >
                <IconTile icon={icon} tone={tone} size="sm" />
                <span className="min-w-0 flex-1 truncate">{label}</span>
                <ChevronRight className="size-4 text-muted-foreground transition-transform group-hover:translate-x-0.5" aria-hidden />
              </Link>
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  )
}
