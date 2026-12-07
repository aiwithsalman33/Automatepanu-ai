import type { ComponentType, ReactNode } from "react"

import { CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { IconTile, type IconTileTone } from "@/components/ui/icon-tile"

/**
 * Header for a form section card: a tinted icon tile beside the title
 * and a one-line description. Keeps setup pages (AI agent, settings)
 * scannable as a stack of clearly named sections.
 */
export function SectionCardHeader({
  icon,
  tone = "indigo",
  title,
  description,
}: {
  icon: ComponentType<{ className?: string }>
  tone?: IconTileTone
  title: ReactNode
  description?: ReactNode
}) {
  return (
    <CardHeader className="flex items-start gap-3">
      <IconTile icon={icon} tone={tone} size="lg" />
      <div className="min-w-0 flex-1 space-y-1">
        <CardTitle className="text-base font-semibold">{title}</CardTitle>
        {description ? <CardDescription>{description}</CardDescription> : null}
      </div>
    </CardHeader>
  )
}
