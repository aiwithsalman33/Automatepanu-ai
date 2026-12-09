import { describe, expect, it } from 'vitest'
import { csvCell, csvPhoneCell, toCsv } from './csv'

describe('csvCell', () => {
  it('leaves plain values alone and quotes commas, quotes and newlines', () => {
    expect(csvCell('Priya')).toBe('Priya')
    expect(csvCell(42)).toBe('42')
    expect(csvCell(null)).toBe('')
    expect(csvCell(undefined)).toBe('')
    expect(csvCell('Kochi, Kerala')).toBe('"Kochi, Kerala"')
    expect(csvCell('say "hi"')).toBe('"say ""hi"""')
    expect(csvCell('line 1\nline 2')).toBe('"line 1\nline 2"')
  })

  it('neutralises cells a spreadsheet would run as a formula', () => {
    expect(csvCell('=HYPERLINK("http://evil.test","x")')).toBe(`"'=HYPERLINK(""http://evil.test"",""x"")"`)
    expect(csvCell('+1 cmd')).toBe("'+1 cmd")
    expect(csvCell('@SUM(A1)')).toBe("'@SUM(A1)")
    expect(csvCell('-2+3')).toBe("'-2+3")
    expect(csvCell('\tx')).toBe("'\tx")
  })

  it('keeps phone numbers and negative numbers readable', () => {
    expect(csvCell('+919845012345')).toBe('+919845012345')
    expect(csvCell('+91 98450-12345')).toBe('+91 98450-12345')
    expect(csvCell('-5')).toBe('-5')
    expect(csvCell('-5.25')).toBe('-5.25')
  })
})

describe('toCsv', () => {
  it('writes a BOM, a header row and CRLF rows', () => {
    expect(toCsv(['Name', 'City'], [['Priya', 'Kochi'], ['Ravi', null]])).toBe('﻿Name,City\r\nPriya,Kochi\r\nRavi,\r\n')
  })
})

describe('csvPhoneCell', () => {
  it('keeps a bare phone number as text so a spreadsheet keeps the + and leading zeros', () => {
    expect(csvPhoneCell('+919845012345')).toBe('"=""+919845012345"""')
    expect(csvPhoneCell('09845012345')).toBe('"=""09845012345"""')
  })

  it('treats anything else like any other cell', () => {
    expect(csvPhoneCell('+91 98450 12345')).toBe('+91 98450 12345')
    expect(csvPhoneCell('=1+1')).toBe("'=1+1")
    expect(csvPhoneCell(null)).toBe('')
    expect(csvPhoneCell('123')).toBe('123')
  })
})
