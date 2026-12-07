import type * as React from "react"

import { CircleInfoIcon } from "@/components/icons"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"

/** An explanation kept out of sight: an (i) that shows the sentence on hover or focus. */
export function InfoTip({
  children,
  label = "More about this",
}: {
  children: React.ReactNode
  label?: string
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            aria-label={label}
            data-info-tip
            className="inline-flex size-4 items-center justify-center rounded-full text-faint outline-none hover:text-muted-foreground"
          />
        }
      >
        <CircleInfoIcon className="size-3.5" />
      </TooltipTrigger>
      <TooltipContent className="max-w-72 font-normal whitespace-normal">{children}</TooltipContent>
    </Tooltip>
  )
}
