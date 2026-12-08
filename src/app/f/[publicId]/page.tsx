import type { Metadata } from 'next'
import { headers } from 'next/headers'
import { notFound } from 'next/navigation'
import { cache } from 'react'
import { NextIntlClientProvider } from 'next-intl'
import { Lock } from 'lucide-react'

import { serviceDb } from '@/lib/db/server'
import { readUtm } from '@/lib/forms/embed'
import {
  loadPublicAccount,
  loadPublicForm,
  publicSchema,
  publicSettings,
  type OpenState,
} from '@/lib/forms/public-form'
import { formPublicT } from '@/lib/forms/public-messages'
import { LIMITS } from '@/lib/forms/schema'
import { turnstileKeys } from '@/lib/forms/turnstile'
import { checkRateLimit, getClientIp, RATE_LIMITS } from '@/lib/rate-limit'
import { PublicForm } from '@/components/forms/public/public-form'
import { cn } from '@/lib/utils'

type Props = {
  params: Promise<{ publicId: string }>
  searchParams: Promise<Record<string, string | string[] | undefined>>
}

// One load per request, shared by generateMetadata and the page.
const getForm = cache(async (publicId: string) => loadPublicForm(serviceDb(), publicId))

function query(sp: Record<string, string | string[] | undefined>): URLSearchParams {
  const out = new URLSearchParams()
  for (const [k, v] of Object.entries(sp)) {
    const one = Array.isArray(v) ? v[0] : v
    if (typeof one === 'string') out.set(k, one)
  }
  return out
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { publicId } = await params
  const form = await getForm(publicId)
  if (!form) return { title: { absolute: 'Not found' }, robots: { index: false, follow: false } }
  const description = form.description?.slice(0, 200) || undefined
  return {
    title: { absolute: form.title },
    description,
    robots: form.settings.allow_indexing ? { index: true, follow: true } : { index: false, follow: false },
    // Link previews in WhatsApp and elsewhere.
    openGraph: { title: form.title, description, type: 'website', images: form.theme.cover_url ? [form.theme.cover_url] : undefined },
    twitter: { card: form.theme.cover_url ? 'summary_large_image' : 'summary', title: form.title, description },
  }
}

function Notice({ title, body, embed }: { title: string; body: string; embed: boolean }) {
  return (
    <main className={cn('flex justify-center px-4', embed ? 'py-6' : 'min-h-dvh items-center bg-muted/40 py-12')}>
      <div className="w-full max-w-md rounded-2xl border bg-card p-8 text-center shadow-sm">
        <Lock className="mx-auto mb-3 size-8 text-muted-foreground" aria-hidden />
        <h1 className="text-lg font-semibold">{title}</h1>
        <p className="mt-1 text-sm text-muted-foreground">{body}</p>
      </div>
    </main>
  )
}

const CLOSED_BODY: Record<Exclude<OpenState, 'open'>, string> = {
  closed: 'closedBody',
  expired: 'expiredBody',
  full: 'fullBody',
}

/**
 * /f/:publicId — a published form, for anyone with the link. No session
 * lookup (the proxy passes /f/* straight through); the service client
 * reads only the published schema and public settings, and nothing
 * internal (account or form ids, contact mappings) reaches the page.
 */
export default async function PublicFormPage({ params, searchParams }: Props) {
  const [{ publicId }, sp] = await Promise.all([params, searchParams])
  const q = query(sp)
  const embed = q.get('embed') === '1'

  const form = await getForm(publicId)
  if (!form) notFound()
  const { locale, messages, t } = await formPublicT(form.settings.language)

  const ip = getClientIp(new Request('http://form.local', { headers: await headers() }))
  if (!checkRateLimit(`form-view:${ip}:${publicId}`, RATE_LIMITS.formView).success) {
    return <Notice title={t('busyTitle')} body={t('busyBody')} embed={embed} />
  }
  if (form.state !== 'open') {
    return <Notice title={t('closedTitle')} body={t(CLOSED_BODY[form.state])} embed={embed} />
  }

  const account = await loadPublicAccount(serviceDb(), form.accountId)
  const keys = turnstileKeys()
  const hiddenValues: Record<string, string> = {}
  for (const s of form.schema.sections) {
    for (const f of s.fields) {
      const v = f.type === 'hidden' && f.param ? q.get(f.param)?.trim() : undefined
      if (v) hiddenValues[f.id] = v.slice(0, LIMITS.hiddenValue)
    }
  }

  return (
    <NextIntlClientProvider locale={locale} messages={messages}>
      <main lang={locale} className={cn('flex justify-center', embed ? 'p-2' : 'min-h-dvh bg-muted/40 px-3 py-6 sm:py-12')}>
        <div className="w-full max-w-2xl">
          <PublicForm
            publicId={form.publicId}
            title={form.title}
            description={form.description}
            schema={publicSchema(form.schema)}
            theme={form.theme}
            settings={publicSettings(form.settings)}
            businessName={account.name}
            defaultCountry={account.countryCode}
            hiddenValues={hiddenValues}
            utm={readUtm(q)}
            siteKey={form.settings.require_captcha && keys ? keys.siteKey : null}
            embed={embed}
          />
        </div>
      </main>
    </NextIntlClientProvider>
  )
}
