import { randomBytes } from 'node:crypto'
import { buildMediaPath } from '@/lib/storage/upload-media'
import { FILE_KINDS, LIMITS, type FileKind, type FormField } from './schema'

/** Private bucket for files people attach to form responses. */
export const FORM_FILES_BUCKET = 'form-files'

const MB = 1024 * 1024

/** MIME type by extension, for browsers that send none (or octet-stream). */
const BY_EXTENSION: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
  heic: 'image/heic',
  pdf: 'application/pdf',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  odt: 'application/vnd.oasis.opendocument.text',
  txt: 'text/plain',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  csv: 'text/csv',
  mp3: 'audio/mpeg',
  ogg: 'audio/ogg',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  wav: 'audio/wav',
  mp4: 'video/mp4',
  mov: 'video/quicktime',
  webm: 'video/webm',
}

/** The MIME types a file field accepts. */
export function acceptedMimes(field: Pick<FormField, 'file'>): Set<string> {
  const kinds: readonly FileKind[] = field.file?.kinds ?? []
  return new Set(kinds.flatMap((k) => FILE_KINDS[k]))
}

/** `accept` attribute for the file input: MIME types plus extensions. */
export function acceptAttribute(field: Pick<FormField, 'file'>): string {
  const mimes = acceptedMimes(field)
  const exts = Object.entries(BY_EXTENSION)
    .filter(([, m]) => mimes.has(m))
    .map(([e]) => `.${e}`)
  return [...mimes, ...exts].join(',')
}

/** Largest file a field takes, in bytes. */
export function maxFileBytes(field: Pick<FormField, 'file'>): number {
  return Math.min(field.file?.maxSizeMb ?? 5, LIMITS.fileMaxMb) * MB
}

/** The file's real type: the browser's, unless it's missing or generic. */
export function resolveMime(declared: string, fileName: string): string {
  const m = declared.split(';')[0].trim().toLowerCase()
  if (m && m !== 'application/octet-stream') return m === 'image/jpg' ? 'image/jpeg' : m === 'audio/x-wav' ? 'audio/wav' : m
  const ext = /\.([a-z0-9]{1,5})$/i.exec(fileName)?.[1]?.toLowerCase()
  return (ext && BY_EXTENSION[ext]) || 'application/octet-stream'
}

const startsWith = (b: Uint8Array, bytes: number[], at = 0) => bytes.every((x, i) => b[at + i] === x)
const ascii = (b: Uint8Array, at: number, s: string) => startsWith(b, [...s].map((c) => c.charCodeAt(0)), at)
const ZIP = [0x50, 0x4b, 0x03, 0x04]
const OLE = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]

/**
 * Do the first bytes look like the claimed type? Stops a script or an
 * executable from being stored as "photo.jpg". Text types only need to
 * be free of NUL bytes.
 */
export function contentMatches(mime: string, b: Uint8Array): boolean {
  switch (mime) {
    case 'image/jpeg':
      return startsWith(b, [0xff, 0xd8, 0xff])
    case 'image/png':
      return startsWith(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    case 'image/gif':
      return ascii(b, 0, 'GIF8')
    case 'image/webp':
      return ascii(b, 0, 'RIFF') && ascii(b, 8, 'WEBP')
    case 'image/heic':
    case 'audio/mp4':
    case 'video/mp4':
    case 'video/quicktime':
      return ascii(b, 4, 'ftyp')
    case 'application/pdf':
      return ascii(b, 0, '%PDF-')
    case 'application/vnd.openxmlformats-officedocument.wordprocessingml.document':
    case 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet':
    case 'application/vnd.oasis.opendocument.text':
      return startsWith(b, ZIP)
    case 'application/msword':
    case 'application/vnd.ms-excel':
      return startsWith(b, OLE)
    case 'audio/mpeg':
      return ascii(b, 0, 'ID3') || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0)
    case 'audio/aac':
      return b[0] === 0xff && (b[1] & 0xf6) === 0xf0
    case 'audio/ogg':
      return ascii(b, 0, 'OggS')
    case 'audio/wav':
      return ascii(b, 0, 'RIFF') && ascii(b, 8, 'WAVE')
    case 'video/webm':
      return startsWith(b, [0x1a, 0x45, 0xdf, 0xa3])
    case 'text/plain':
    case 'text/csv':
      return !b.subarray(0, 4096).includes(0)
    default:
      return false
  }
}

/** A display-safe file name: no path, no control characters, ≤ 255 chars. */
export function cleanFileName(name: string): string {
  const base = (name.split(/[\\/]/).pop() ?? '').replace(/[\u0000-\u001f\u007f]/g, '').trim()
  return (base || 'file').slice(-255)
}

/**
 * Where an upload is stored: under the form's account prefix (the
 * form_response_files path check), one folder per form, with a random
 * part so two "photo.jpg" never collide.
 */
export function formFilePath(accountId: string, formId: string, fileName: string): string {
  return buildMediaPath(accountId, `${randomBytes(9).toString('base64url')}-${fileName}`, null, `forms/${formId}`)
}

/** `attachment` with an ASCII fallback name and the real one (RFC 5987). */
export function attachmentHeader(name: string): string {
  const ascii = name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_') || 'file'
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`
}
