'use client'

import { useEffect, useId, useMemo, useState } from 'react'
import { useTranslations } from 'next-intl'
import QRCode from 'qrcode'
import { toast } from 'sonner'
import { Check, Copy, Download, ExternalLink } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Textarea } from '@/components/ui/textarea'
import { embedSnippet, UTM_KEYS, type UtmKey } from '@/lib/forms/embed'
import { publicFormUrl } from '@/lib/forms/forms-api'
import { appOrigin, copyText } from '../form-status'

function CopyButton({ text, label }: { text: string; label: string }) {
  const t = useTranslations('Forms.share')
  const [done, setDone] = useState(false)
  return (
    <Button
      type="button"
      variant="outline"
      onClick={async () => {
        if (await copyText(text)) {
          setDone(true)
          toast.success(t('copied'))
          setTimeout(() => setDone(false), 1500)
        }
      }}
    >
      {done ? <Check aria-hidden /> : <Copy aria-hidden />} {label}
    </Button>
  )
}

function slug(title: string): string {
  return (
    title
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || 'form'
  )
}

function download(href: string, name: string) {
  const a = document.createElement('a')
  a.href = href
  a.download = name
  document.body.appendChild(a)
  a.click()
  a.remove()
}

/** Share: the public link, a QR code, an embed snippet and a link-with-UTM builder. */
export function ShareDialog({
  open,
  onOpenChange,
  publicId,
  title,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  publicId: string
  title: string
}) {
  const t = useTranslations('Forms.share')
  const origin = appOrigin()
  const link = publicFormUrl(origin, publicId)
  const [utm, setUtm] = useState<Partial<Record<UtmKey, string>>>({ utm_source: 'whatsapp' })
  const utmLink = useMemo(
    () => publicFormUrl(origin, publicId, Object.fromEntries(Object.entries(utm).map(([k, v]) => [k, (v ?? '').trim()]))),
    [origin, publicId, utm],
  )
  const [qrPng, setQrPng] = useState<string | null>(null)
  const [qrSvg, setQrSvg] = useState<string | null>(null)
  const ids = useId()

  useEffect(() => {
    if (!open) return
    let cancelled = false
    void Promise.all([
      QRCode.toDataURL(link, { margin: 2, width: 512, errorCorrectionLevel: 'M' }),
      QRCode.toString(link, { type: 'svg', margin: 2, errorCorrectionLevel: 'M' }),
    ]).then(([png, svg]) => {
      if (cancelled) return
      setQrPng(png)
      setQrSvg(svg)
    })
    return () => {
      cancelled = true
    }
  }, [open, link])

  const name = slug(title)

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{t('title')}</DialogTitle>
          <DialogDescription>{t('description')}</DialogDescription>
        </DialogHeader>
        <Tabs defaultValue="link">
          <TabsList>
            <TabsTrigger value="link">{t('tabs.link')}</TabsTrigger>
            <TabsTrigger value="qr">{t('tabs.qr')}</TabsTrigger>
            <TabsTrigger value="embed">{t('tabs.embed')}</TabsTrigger>
            <TabsTrigger value="utm">{t('tabs.utm')}</TabsTrigger>
          </TabsList>

          <TabsContent value="link" className="space-y-3 pt-4">
            <Input readOnly value={link} aria-label={t('linkLabel')} onFocus={(e) => e.currentTarget.select()} />
            <div className="flex flex-wrap gap-2">
              <CopyButton text={link} label={t('copyLink')} />
              <a href={link} target="_blank" rel="noopener noreferrer" className="inline-flex h-(--control-h) items-center gap-1.5 rounded-lg px-3 text-sm font-medium text-muted-foreground hover:bg-muted hover:text-foreground">
                <ExternalLink className="size-4" aria-hidden /> {t('open')}
              </a>
            </div>
          </TabsContent>

          <TabsContent value="qr" className="space-y-3 pt-4">
            <div className="flex justify-center rounded-xl bg-white p-4">
              {qrPng ? (
                // eslint-disable-next-line @next/next/no-img-element -- generated data URL
                <img src={qrPng} alt={t('qrAlt', { title })} className="size-56" />
              ) : (
                <div className="size-56 animate-pulse rounded-lg bg-muted" />
              )}
            </div>
            <div className="flex flex-wrap justify-center gap-2">
              <Button variant="outline" disabled={!qrPng} onClick={() => qrPng && download(qrPng, `${name}-qr.png`)}>
                <Download aria-hidden /> PNG
              </Button>
              <Button
                variant="outline"
                disabled={!qrSvg}
                onClick={() => {
                  if (!qrSvg) return
                  const url = URL.createObjectURL(new Blob([qrSvg], { type: 'image/svg+xml' }))
                  download(url, `${name}-qr.svg`)
                  setTimeout(() => URL.revokeObjectURL(url), 10_000)
                }}
              >
                <Download aria-hidden /> SVG
              </Button>
            </div>
          </TabsContent>

          <TabsContent value="embed" className="space-y-3 pt-4">
            <p className="text-sm text-muted-foreground">{t('embedHint')}</p>
            <Textarea readOnly rows={6} className="font-mono text-xs" value={embedSnippet(origin || 'https://example.com', publicId, title)} aria-label={t('embedLabel')} onFocus={(e) => e.currentTarget.select()} />
            <CopyButton text={embedSnippet(origin || 'https://example.com', publicId, title)} label={t('copyEmbed')} />
          </TabsContent>

          <TabsContent value="utm" className="space-y-3 pt-4">
            <p className="text-sm text-muted-foreground">{t('utmHint')}</p>
            <div className="grid gap-3 sm:grid-cols-2">
              {UTM_KEYS.map((k) => (
                <div key={k} className="space-y-1">
                  <Label htmlFor={`${ids}-${k}`} className="font-mono text-xs">
                    {k}
                  </Label>
                  <Input
                    id={`${ids}-${k}`}
                    value={utm[k] ?? ''}
                    maxLength={100}
                    placeholder={t(`utmPlaceholders.${k}`)}
                    onChange={(e) => setUtm((u) => ({ ...u, [k]: e.target.value }))}
                  />
                </div>
              ))}
            </div>
            <Input readOnly value={utmLink} aria-label={t('utmLink')} onFocus={(e) => e.currentTarget.select()} />
            <CopyButton text={utmLink} label={t('copyLink')} />
          </TabsContent>
        </Tabs>
      </DialogContent>
    </Dialog>
  )
}
