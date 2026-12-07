import type { ReactNode } from "react"

import { cn } from "@/lib/utils"

/**
 * Heading for a group of cards on a page: a small uppercase label, the
 * title, and an optional hint or action on the right.
 */
export function SectionHeading({
  eyebrow,
  title,
  hint,
  id,
  className,
}: {
  eyebrow: string
  title: string
  hint?: ReactNode
  id?: string
  className?: string
}) {
  return (
    <div className={cn("mb-3 flex flex-wrap items-end justify-between gap-x-4 gap-y-1", className)}>
      <div className="min-w-0">
        <p className="text-[11px] font-semibold tracking-[0.08em] text-muted-foreground uppercase">{eyebrow}</p>
        <h2 id={id} className="mt-0.5 text-lg font-semibold tracking-tight text-foreground">
          {title}
        </h2>
      </div>
      {hint ? <div className="text-xs text-muted-foreground">{hint}</div> : null}
    </div>
  )
}
