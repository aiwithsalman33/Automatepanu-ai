import { createTranslator } from 'next-intl'
import { FORM_LANGUAGES, type FormLanguage } from './schema'

type Messages = Record<string, unknown>

/**
 * The public page speaks the form's language (its Settings → Look),
 * whatever the app's own locale is. Only the FormPublic strings are
 * loaded and sent to the browser.
 */
export async function formPublicMessages(lang: string): Promise<{ locale: FormLanguage; messages: { FormPublic: Messages } }> {
  const locale = (FORM_LANGUAGES as readonly string[]).includes(lang) ? (lang as FormLanguage) : 'en'
  const all = (await import(`../../../messages/${locale}.json`)).default as { FormPublic: Messages }
  return { locale, messages: { FormPublic: all.FormPublic } }
}

/** Server-side translator for the FormPublic namespace in the form's language. */
export async function formPublicT(lang: string) {
  const { locale, messages } = await formPublicMessages(lang)
  const t = createTranslator({ locale, messages, namespace: 'FormPublic' as never }) as unknown as (
    key: string,
    values?: Record<string, string | number>,
  ) => string
  return { locale, messages, t }
}
