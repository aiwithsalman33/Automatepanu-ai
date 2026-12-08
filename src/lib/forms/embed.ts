/**
 * Embedding a form in another website: an iframe of /f/<id>?embed=1 plus
 * a few lines that grow the iframe to the form's height. The form page
 * posts EMBED_MESSAGE with its height; the snippet only listens to the
 * app's own origin and only resizes the iframe of that form. Pure.
 */

export const EMBED_MESSAGE = 'form-embed:height'

export interface EmbedHeightMessage {
  type: typeof EMBED_MESSAGE
  id: string
  height: number
}

export function isEmbedHeightMessage(v: unknown): v is EmbedHeightMessage {
  if (!v || typeof v !== 'object') return false
  const m = v as Record<string, unknown>
  return m.type === EMBED_MESSAGE && typeof m.id === 'string' && typeof m.height === 'number' && Number.isFinite(m.height)
}

function escapeAttr(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

/** The HTML a business pastes into its site. */
export function embedSnippet(origin: string, publicId: string, title: string): string {
  const src = new URL(`/f/${encodeURIComponent(publicId)}`, origin)
  src.searchParams.set('embed', '1')
  const o = new URL(origin).origin
  return [
    `<iframe src="${escapeAttr(src.toString())}" title="${escapeAttr(title)}" data-form-id="${escapeAttr(publicId)}" loading="lazy" style="width:100%;min-height:640px;border:0;"></iframe>`,
    `<script>window.addEventListener("message",function(e){if(e.origin!==${JSON.stringify(o)})return;var d=e.data;` +
      `if(!d||d.type!==${JSON.stringify(EMBED_MESSAGE)}||typeof d.height!=="number")return;` +
      `document.querySelectorAll('iframe[data-form-id="'+String(d.id).replace(/[^A-Za-z0-9_-]/g,"")+'"]').forEach(function(f){f.style.height=Math.ceil(d.height)+"px";});});</script>`,
  ].join('\n')
}

export const UTM_KEYS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'ref'] as const
export type UtmKey = (typeof UTM_KEYS)[number]

/** Read UTM values (and ref) from a URL's query, trimmed and capped. */
export function readUtm(params: URLSearchParams): Partial<Record<UtmKey, string>> {
  const out: Partial<Record<UtmKey, string>> = {}
  for (const k of UTM_KEYS) {
    const v = params.get(k)?.trim()
    if (v) out[k] = v.slice(0, 200)
  }
  return out
}
