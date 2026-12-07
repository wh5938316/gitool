import { Collapsible as CollapsiblePrimitive } from "@base-ui/react/collapsible"
import { useState } from "react"
import type * as React from "react"

import { ChevronRightIcon } from "@/components/icons"
import { ROW } from "@/components/page"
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
  const [open, setOpen] = useState(defaultOpen)
  return (
    <CollapsiblePrimitive.Root
      open={open}
      onOpenChange={setOpen}
      render={<div className="flex min-w-0 flex-col" {...props} />}
    >
      <CollapsiblePrimitive.Trigger
        data-fold-toggle
        className="mp-press -ml-1.5 flex h-6 w-fit items-center gap-1 rounded-md px-1.5 text-cap text-ctl outline-none hover:bg-pill hover:text-fg"
      >
        <ChevronRightIcon
          className={cn(
            "size-3 transition-transform duration-200 ease-mp-out",
            open && "rotate-90"
          )}
        />
        {label}
      </CollapsiblePrimitive.Trigger>
      <CollapsiblePrimitive.Panel keepMounted className="mp-collapse" data-fold-panel>
        <div className="pt-1.5 pb-0.5">{children}</div>
      </CollapsiblePrimitive.Panel>
    </CollapsiblePrimitive.Root>
  )
}
