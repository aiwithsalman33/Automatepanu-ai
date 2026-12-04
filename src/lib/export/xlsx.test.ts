import { describe, expect, it } from 'vitest'
import { columnName, crc32, toXlsx, xmlText, zipStore } from './xlsx'

/** Read back a stored (uncompressed) zip, checking each entry's CRC. */
function unzip(buf: Uint8Array): Map<string, string> {
  const v = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
  const dec = new TextDecoder()
  const out = new Map<string, string>()
  let pos = 0
  while (v.getUint32(pos, true) === 0x04034b50) {
    expect(v.getUint16(pos + 8, true)).toBe(0) // stored
    const crc = v.getUint32(pos + 14, true)
    const size = v.getUint32(pos + 18, true)
    const nameLen = v.getUint16(pos + 26, true)
    const name = dec.decode(buf.subarray(pos + 30, pos + 30 + nameLen))
    const data = buf.subarray(pos + 30 + nameLen, pos + 30 + nameLen + size)
    expect(crc32(data)).toBe(crc)
    out.set(name, dec.decode(data))
    pos += 30 + nameLen + size
  }
  // The end-of-central-directory record lists every entry.
  const end = buf.length - 22
  expect(v.getUint32(end, true)).toBe(0x06054b50)
  expect(v.getUint16(end + 10, true)).toBe(out.size)
  return out
}

describe('crc32', () => {
  it('matches the standard check value', () => {
    expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926)
    expect(crc32(new Uint8Array())).toBe(0)
  })
})

describe('zipStore', () => {
  it('round-trips entries', () => {
    const enc = new TextEncoder()
    const files = unzip(zipStore([{ name: 'a.txt', data: enc.encode('hello') }, { name: 'dir/b.txt', data: enc.encode('wörld') }]))
    expect(Object.fromEntries(files)).toEqual({ 'a.txt': 'hello', 'dir/b.txt': 'wörld' })
  })
})

describe('helpers', () => {
  it('names columns like Excel', () => {
    expect([0, 1, 25, 26, 27, 51, 52, 701, 702].map(columnName)).toEqual(['A', 'B', 'Z', 'AA', 'AB', 'AZ', 'BA', 'ZZ', 'AAA'])
  })
  it('escapes XML and drops characters XML cannot hold', () => {
    expect(xmlText('a<b>&"c"\u0001')).toBe('a&lt;b&gt;&amp;&quot;c&quot;')
  })
})

describe('toXlsx', () => {
  const book = unzip(toXlsx('Leads', ['Name', 'Phone', 'Score'], [['Priya <VIP>', '+919845012345', 7], ['=cmd()', null, true]]))

  it('has every part a spreadsheet app needs', () => {
    expect([...book.keys()].sort()).toEqual(
      ['[Content_Types].xml', '_rels/.rels', 'xl/_rels/workbook.xml.rels', 'xl/styles.xml', 'xl/workbook.xml', 'xl/worksheets/sheet1.xml'].sort(),
    )
    expect(book.get('xl/workbook.xml')).toContain('<sheet name="Leads" sheetId="1" r:id="rId1"/>')
  })

  it('writes a bold header, text as inline strings and numbers as numbers', () => {
    const sheet = book.get('xl/worksheets/sheet1.xml')!
    expect(sheet).toContain('<c r="A1" s="1" t="inlineStr"><is><t xml:space="preserve">Name</t></is></c>')
    expect(sheet).toContain('<t xml:space="preserve">Priya &lt;VIP&gt;</t>')
    expect(sheet).toContain('<t xml:space="preserve">+919845012345</t>')
    expect(sheet).toContain('<c r="C2"><v>7</v></c>')
    expect(sheet).toContain('<c r="C3" t="b"><v>1</v></c>')
    expect(sheet).toContain('<dimension ref="A1:C3"/>')
    expect(sheet).toContain('state="frozen"')
  })

  it('never writes a formula', () => {
    const sheet = book.get('xl/worksheets/sheet1.xml')!
    expect(sheet).not.toContain('<f>')
    expect(sheet).toContain('<t xml:space="preserve">=cmd()</t>')
  })

  it('cleans up sheet names Excel would reject', () => {
    const wb = unzip(toXlsx('a/b:c*d?[e]-a-very-long-name-over-31-chars', ['x'], [])).get('xl/workbook.xml')!
    const name = /<sheet name="([^"]+)"/.exec(wb)![1]
    expect(name).not.toMatch(/[:\\/?*[\]]/)
    expect(name.length).toBeLessThanOrEqual(31)
  })
})
