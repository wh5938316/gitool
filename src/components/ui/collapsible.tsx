import { Collapsible as CollapsiblePrimitive } from "@base-ui/react/collapsible"
import type * as React from "react"

import { ChevronRightIcon } from "@/components/icons"
import { cn } from "@/lib/utils"

/**
 * A fold: one line that opens to show more. Every fold is built from these three, so they
 * look and give alike; none uses Base UI's trigger itself.
 */
const Collapsible = CollapsiblePrimitive.Root

const SIZES = {
  /** A 24px line in caption type: most folds. */
  sm: "h-6 gap-1 text-cap",
  /** A 28px line in body type, its label in medium weight: an operation's dialog. */
  md: "h-7 gap-1.5 text-xs",
}

/**
 * Where a toggle stands. Its box (the hover ground) is on the line its row starts on, with the
 * text above it and the edge of the card or page, and the chevron falls where it falls inside:
 * the owner, 2026-12-10, "button 左对齐", then the same for every fold.
 */
const PLACEMENTS = {
  /** At the start of a line of its own, as wide as its label. */
  start: "w-fit max-w-full",
  /** Across its whole line, as wide as what it holds, with room for a summary after the label. */
  line: "",
  /** At the end of another line, the chevron after the label ("Details ›"). */
  end: "shrink-0",
}

/**
 * A fold's toggle: a chevron that turns as it opens, its label, and on a "line" toggle an
 * optional summary (an output's last line, in code type, cut with an ellipsis). Pressed, its box
 * (the hover ground, as wide as the dialog for a "line" toggle) holds still and its chevron and
 * words give (`mp-press-inside`, index.css), as a tab's label does over its thumb: a box a
 * thousand pixels wide drawn in at 0.96 pulls its ends in by twenty. Opens on the click, as
 * any button: a fold is not a popup's trigger.
 */
function CollapsibleTrigger({
  label,
  summary,
  size = "sm",
  placement = "start",
  ...props
}: Omit<CollapsiblePrimitive.Trigger.Props, "className" | "children" | "render"> & {
  label: React.ReactNode
  summary?: React.ReactNode
  size?: keyof typeof SIZES
  placement?: keyof typeof PLACEMENTS
}) {
  const chevron = (
    <ChevronRightIcon className="size-3 shrink-0 transition-transform duration-200 ease-mp-out group-data-panel-open/fold:rotate-90" />
  )
  return (
    <CollapsiblePrimitive.Trigger
      data-slot="collapsible-trigger"
      className={cn(
        "group/fold mp-press-inside flex min-w-0 items-center rounded-md px-1.5 text-ctl hover:bg-pill hover:text-fg",
        SIZES[size],
        PLACEMENTS[placement]
      )}
      {...props}
    >
      {placement !== "end" && chevron}
      <span className={cn("shrink-0", size === "md" && "font-medium")}>{label}</span>
      {summary !== undefined && summary !== null && summary !== "" && (
        <span
          className="min-w-0 truncate font-mono text-cap text-muted-foreground"
          data-fold-summary
        >
          {summary}
        </span>
      )}
      {placement === "end" && chevron}
    </CollapsiblePrimitive.Trigger>
  )
}

/** What a fold holds: kept in the page while closed, and opened and closed with a short slide. */
function CollapsiblePanel({
  className,
  ...props
}: Omit<CollapsiblePrimitive.Panel.Props, "className" | "keepMounted"> & { className?: string }) {
  return (
    <CollapsiblePrimitive.Panel
      keepMounted
      data-fold-panel
      className={cn("mp-collapse", className)}
      {...props}
    />
  )
}

export { Collapsible, CollapsiblePanel, CollapsibleTrigger }
