import { describe, expect, it } from 'vitest'
import { attachmentHeader, acceptAttribute, acceptedMimes, cleanFileName, contentMatches, formFilePath, maxFileBytes, resolveMime } from './files'

const bytes = (...xs: (number | string)[]) =>
  new Uint8Array(xs.flatMap((x) => (typeof x === 'string' ? [...x].map((c) => c.charCodeAt(0)) : [x])))

describe('file rules', () => {
  const field = { file: { kinds: ['image', 'pdf'] as ('image' | 'pdf')[], maxSizeMb: 2, maxFiles: 1 } }

  it('accepts the MIME types of the chosen kinds only', () => {
    const m = acceptedMimes(field)
    expect(m.has('image/png')).toBe(true)
    expect(m.has('application/pdf')).toBe(true)
    expect(m.has('text/plain')).toBe(false)
    expect(acceptAttribute(field)).toContain('.pdf')
    expect(acceptAttribute(field)).not.toContain('.docx')
  })

  it('caps the size at the field’s limit', () => {
    expect(maxFileBytes(field)).toBe(2 * 1024 * 1024)
    expect(maxFileBytes({ file: { kinds: ['pdf'], maxSizeMb: 999, maxFiles: 1 } })).toBe(25 * 1024 * 1024)
  })

  it('trusts a specific declared type, else the extension', () => {
    expect(resolveMime('image/png', 'x.jpg')).toBe('image/png')
    expect(resolveMime('image/jpg', 'x')).toBe('image/jpeg')
    expect(resolveMime('', 'Scan.PDF')).toBe('application/pdf')
    expect(resolveMime('application/octet-stream', 'a.docx')).toBe(
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    )
    expect(resolveMime('', 'noext')).toBe('application/octet-stream')
  })

  it('checks the first bytes against the claimed type', () => {
    expect(contentMatches('image/jpeg', bytes(0xff, 0xd8, 0xff, 0xe0))).toBe(true)
    expect(contentMatches('image/png', bytes(0x89, 'PNG', 0x0d, 0x0a, 0x1a, 0x0a))).toBe(true)
    expect(contentMatches('application/pdf', bytes('%PDF-1.7'))).toBe(true)
    expect(contentMatches('image/webp', bytes('RIFF', 0, 0, 0, 0, 'WEBP'))).toBe(true)
    expect(contentMatches('video/mp4', bytes(0, 0, 0, 0x18, 'ftypmp42'))).toBe(true)
    expect(contentMatches('text/csv', bytes('a,b\n1,2'))).toBe(true)
    // An HTML page or an executable posing as a photo / PDF / CSV.
    expect(contentMatches('image/jpeg', bytes('<html>'))).toBe(false)
    expect(contentMatches('application/pdf', bytes('MZ', 0x90, 0))).toBe(false)
    expect(contentMatches('text/csv', bytes('MZ', 0, 0))).toBe(false)
    expect(contentMatches('application/x-msdownload', bytes('MZ'))).toBe(false)
  })

  it('cleans names and keeps every file under its account prefix', () => {
    expect(cleanFileName('C:\\Users\\me\\resume.pdf')).toBe('resume.pdf')
    expect(cleanFileName('../../etc/passwd')).toBe('passwd')
    expect(cleanFileName('a\u0000b.txt')).toBe('ab.txt')
    expect(cleanFileName('')).toBe('file')
    const a = formFilePath('acc', 'frm', 'My Photo.JPG')
    const b = formFilePath('acc', 'frm', 'My Photo.JPG')
    expect(a).toMatch(/^account-acc\/forms\/frm\/[A-Za-z0-9_-]+\.jpg$/)
    expect(a).not.toBe(b)
  })
})

describe('attachmentHeader', () => {
  it('gives an ASCII fallback and the exact UTF-8 name', () => {
    expect(attachmentHeader('cv.pdf')).toBe(`attachment; filename="cv.pdf"; filename*=UTF-8''cv.pdf`)
    const h = attachmentHeader('படிவம் "x".csv')
    const ascii = /filename="([^"]*)";/.exec(h)?.[1]
    expect(ascii).toMatch(/^[ -~]+$/)
    expect(ascii).not.toContain('"')
    expect(h).toContain(`filename*=UTF-8''${encodeURIComponent('படிவம் "x".csv')}`)
  })
})
