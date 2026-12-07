import { cn } from "cn"
import { EllipsisIcon } from "lucide-react"
import type * as React from "react"

import { Button } from "@/components/ui/button"
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "@/components/ui/context-menu"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"

/**
 * Where the "…" button shows: while the pointer is over its row, while it or anything in its
 * row has keyboard focus, and while its menu (or the row's right-click menu) is open.
 * Hidden otherwise, but still in the tab order.
 */
const REVEAL =
  "opacity-0 group-hover/row:opacity-100 group-has-focus-visible/row:opacity-100 group-data-popup-open/row:opacity-100 focus-visible:opacity-100 data-popup-open:opacity-100"

/** The "…" button at the end of a row, opening the row's actions. */
export function RowMenuButton({
  label,
  items,
  className,
  alwaysShown = false,
}: {
  /** The button's accessible name: "Actions for main", say. */
  label: string
  items: React.ReactNode
  className?: string
  /** Shown all the time (in a page's top bar, which is not a row). */
  alwaysShown?: boolean
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            variant="ghost"
            size="icon"
            aria-label={label}
            data-row-menu
            className={cn(!alwaysShown && REVEAL, className)}
          />
        }
      >
        <EllipsisIcon />
      </DropdownMenuTrigger>
      <DropdownMenuContent>{items}</DropdownMenuContent>
    </DropdownMenu>
  )
}

/**
 * A row whose actions are in a menu: the "…" button at its end, and the same menu on a
 * right-click anywhere on the row. `render` is the row's element (an <li>, say), which
 * gets the row's classes and data attributes from the caller.
 */
export function MenuRow({
  label,
  items,
  render,
  children,
  menuClassName,
}: {
  label: string
  items: React.ReactNode
  render: React.ReactElement
  children: React.ReactNode
  menuClassName?: string
}) {
  return (
    <ContextMenu>
      <ContextMenuTrigger render={render}>
        {children}
        <RowMenuButton label={label} items={items} className={menuClassName} />
      </ContextMenuTrigger>
      <ContextMenuContent>{items}</ContextMenuContent>
    </ContextMenu>
  )
}
