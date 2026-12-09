import type * as React from "react"

import { ROW } from "@/components/page"
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "@/components/ui/collapsible"
import { cn } from "@/lib/utils"

/** What in a row is a control of its own, and the fold's content: a click there is theirs. */
const ROW_CONTROLS =
  "button, a, input, label, select, textarea, [role], [data-path-label], [data-fold-panel], [data-error-notice]"

/**
 * A row with a fold opens or closes it on a click anywhere on it that is not one of its
 * controls, as a disclosure row does on the Mac (Magpie's rule 13); the fold's own toggle
 * stays the control the keyboard and screen readers use, with its `aria-expanded`. A click
 * that ends a text selection does nothing.
 */
export function toggleFoldOnClick(event: React.MouseEvent<HTMLElement>) {
  const target = event.target
  if (!(target instanceof Element) || target.closest(ROW_CONTROLS) !== null) return
  if (!(window.getSelection()?.isCollapsed ?? true)) return
  event.currentTarget.querySelector<HTMLElement>("[data-fold-toggle]")?.click()
}

/** A settings row: a name, a short description only where it helps (wrapping), and what is set. */
export function SettingRow({
  name,
  description,
  children,
  className,
  ...props
}: {
  name: React.ReactNode
  description?: React.ReactNode
  children?: React.ReactNode
} & React.ComponentProps<"div">) {
  return (
    <div className={cn(ROW, "items-start gap-4 py-3", className)} {...props}>
      <div className="min-w-0 flex-1 pt-px">
        <div className="text-sm font-medium text-fg">{name}</div>
        {description !== undefined && (
          <div className="mt-0.5 text-cap text-pretty text-muted-foreground">{description}</div>
        )}
      </div>
      {children !== undefined && (
        <div className="flex max-w-[60%] min-w-0 shrink-0 flex-col items-end gap-1.5">
          {children}
        </div>
      )}
    </div>
  )
}

/**
 * A fold opened on demand under a row (Magpie's "advanced" helper): closed by default,
 * open by itself when what it holds is not the default or needs fixing.
 */
export function Fold({
  label,
  defaultOpen,
  children,
  ...props
}: {
  label: string
  defaultOpen: boolean
  children: React.ReactNode
} & Record<`data-${string}`, string>) {
  return (
    <Collapsible
      defaultOpen={defaultOpen}
      render={<div className="flex min-w-0 flex-col" {...props} />}
    >
      <CollapsibleTrigger data-fold-toggle label={label} />
      {/* The panel clips what it holds (it slides): its sides are moved out and padded back in,
          and its foot is 3px, so a field flush with its start or foot keeps its 3px focus glow. */}
      <CollapsiblePanel className="-mx-1">
        <div className="px-1 pt-1.5 pb-0.75">{children}</div>
      </CollapsiblePanel>
    </Collapsible>
  )
}
