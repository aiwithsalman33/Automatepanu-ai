import { brand } from '@/config/brand'
import type { EmailMessage } from '@/lib/email/mailer'
import { escapeHtml } from '@/lib/email/templates'
import { getT } from '@/lib/i18n/translate'

/**
 * "New response" email to the members a form notifies. Who answered and
 * a link into the CRM; never the answers themselves (they stay behind
 * sign-in).
 */
export function formResponseEmail(to: string, p: { formTitle: string; who: string; url: string }): EmailMessage {
  const t = getT('FormEmails')
  const subject = t('subject', { form: p.formTitle, name: p.who })
  const intro = t('intro', { form: p.formTitle, name: p.who })
  const url = escapeHtml(p.url)
  return {
    to,
    subject: subject.slice(0, 250),
    text: `${intro}\n\n${t('open')}: ${p.url}\n\n— ${brand.name}`,
    html: `<!doctype html><html><body style="font-family:system-ui,sans-serif;line-height:1.5;color:#111">
<p>${escapeHtml(intro)}</p>
<p><a href="${url}" style="display:inline-block;padding:10px 16px;background:#16a34a;color:#fff;border-radius:6px;text-decoration:none">${escapeHtml(t('open'))}</a></p>
<p style="color:#666;font-size:13px">${escapeHtml(t('footer', { app: brand.name }))}</p>
</body></html>`,
  }
}
