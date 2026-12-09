/**
 * CSV for spreadsheet apps (RFC 4180, CRLF rows, UTF-8 with a BOM so
 * Excel reads non-ASCII names correctly).
 *
 * Cells that a spreadsheet would run as a formula (starting with = + - @,
 * a tab or a carriage return) are prefixed with an apostrophe, so a lead
 * named "=HYPERLINK(...)" stays text ("CSV injection").
 */

export type Cell = string | number | boolean | null | undefined

const FORMULA_START = /^[=+\-@\t\r]/
/** Starts like a formula but is only a number or a phone number ("-5", "+91 98450-12345"). */
const SAFE_VALUE = /^[+-]?[\d ().-]*\d[\d ().-]*$/

export function csvCell(value: Cell): string {
  if (value === null || value === undefined) return ''
  let s = typeof value === 'string' ? value : String(value)
  if (typeof value === 'string' && FORMULA_START.test(s) && !SAFE_VALUE.test(s)) s = `'${s}`
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

export function toCsv(headers: readonly string[], rows: readonly (readonly Cell[])[]): string {
  const lines = [headers, ...rows].map((r) => r.map(csvCell).join(','))
  return '﻿' + lines.join('\r\n') + '\r\n'
}

const PHONE_DIGITS = /^\+?[0-9]{5,16}$/

/**
 * A phone number as a cell Excel and Google Sheets keep as text:
 * "+919876543210" would otherwise become 9.19877E+11. Only a bare number
 * (optional +, digits) is wrapped as ="…", so nothing a person typed can
 * become a formula; anything else is an ordinary, escaped cell.
 */
export function csvPhoneCell(value: string | null | undefined): string {
  return value && PHONE_DIGITS.test(value) ? `"=""${value}"""` : csvCell(value)
}
