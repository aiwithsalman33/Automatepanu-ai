import type { ComponentType } from "react"

import { cn } from "@/lib/utils"

/**
 * A small rounded square holding an icon, tinted by tone. Used beside
 * metric labels, on quick actions and on section cards so related things
 * are easy to spot. Brand indigo first; the other tones only tell
 * neighbouring items apart and carry no status meaning.
 */
const TONES = {
  indigo: "bg-indigo-50 text-indigo-600 ring-indigo-100",
  violet: "bg-violet-50 text-violet-600 ring-violet-100",
  sky: "bg-sky-50 text-sky-600 ring-sky-100",
  emerald: "bg-emerald-50 text-emerald-600 ring-emerald-100",
  amber: "bg-amber-50 text-amber-600 ring-amber-100",
  slate: "bg-zinc-100 text-zinc-600 ring-zinc-200",
} as const

export type IconTileTone = keyof typeof TONES

export function IconTile({
  icon: Icon,
  tone = "indigo",
  size = "md",
  className,
}: {
  icon: ComponentType<{ className?: string }>
  tone?: IconTileTone
  size?: "sm" | "md" | "lg"
  className?: string
}) {
  return (
    <span
      aria-hidden
      className={cn(
        "inline-flex shrink-0 items-center justify-center rounded-lg ring-1 ring-inset",
        TONES[tone],
        size === "sm" ? "size-7 [&_svg]:size-3.5" : size === "lg" ? "size-10 [&_svg]:size-5" : "size-8 [&_svg]:size-4",
        className
      )}
    >
      <Icon />
    </span>
  )
}
