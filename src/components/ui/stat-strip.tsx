import type { ComponentType, ReactNode } from "react"

import { IconTile, type IconTileTone } from "@/components/ui/icon-tile"
import { Skeleton } from "@/components/ui/skeleton"

export interface StatStripItem {
  key: string
  label: string
  value: ReactNode
  icon: ComponentType<{ className?: string }>
  tone: IconTileTone
}

/**
 * A row of small summary cards at the top of a list page: icon tile,
 * number, label. `items` null shows placeholders.
 */
export function StatStrip({ items, count = 4 }: { items: StatStripItem[] | null; count?: number }) {
  return (
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
      {items
        ? items.map((it) => (
            <div key={it.key} className="flex min-w-0 items-center gap-3 rounded-xl bg-card p-4 shadow-card ring-1 ring-border">
              <IconTile icon={it.icon} tone={it.tone} size="lg" />
              <div className="min-w-0">
                <p className="text-xl leading-tight font-semibold text-foreground tabular-nums">{it.value}</p>
                <p className="truncate text-xs text-muted-foreground">{it.label}</p>
              </div>
            </div>
          ))
        : Array.from({ length: count }).map((_, i) => <Skeleton key={i} className="h-[74px] rounded-xl bg-card" />)}
    </div>
  )
}
