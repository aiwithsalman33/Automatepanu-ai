'use client'

import { useMemo } from 'react'
import { useFormatter, useLocale } from 'next-intl'

/**
 * Number formatting for the Ads page. Money is shown in the ad
 * account's own currency; unit costs (CPC, CPL) keep two decimals since
 * they are often small, totals round to whole units.
 */
export function useAdsFormat(currency: string | null) {
  const format = useFormatter()
  const locale = useLocale()
  return useMemo(() => {
    const money = (v: number | null, unit = false, compact = false): string => {
      if (v == null || !currency) return '—'
      const digits = compact ? { maximumFractionDigits: 1 } : { minimumFractionDigits: unit ? 2 : 0, maximumFractionDigits: unit ? 2 : 0 }
      const notation = compact ? ('compact' as const) : undefined
      try {
        return new Intl.NumberFormat(locale, { style: 'currency', currency, notation, ...digits }).format(v)
      } catch {
        return format.number(v, { notation, ...digits })
      }
    }
    return {
      money,
      unitMoney: (v: number | null) => money(v, true),
      /** Short money for chart axes: ₹14K. */
      compactMoney: (v: number) => money(v, false, true),
      count: (v: number) => format.number(v),
      compact: (v: number) => format.number(v, { notation: 'compact', maximumFractionDigits: 1 }),
      percent: (v: number | null) =>
        v == null ? '—' : format.number(v, { style: 'percent', minimumFractionDigits: 2, maximumFractionDigits: 2 }),
      day: (ymd: string, long = false) =>
        format.dateTime(new Date(`${ymd}T00:00:00`), long ? { weekday: 'short', day: 'numeric', month: 'short' } : { day: 'numeric', month: 'short' }),
    }
  }, [currency, format, locale])
}
