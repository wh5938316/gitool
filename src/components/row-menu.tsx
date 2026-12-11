import type * as React from "react"
import { useRef } from "react"

import { DotsIcon } from "@/components/icons"
import { PRIMARY, goesToPrimary } from "@/components/row-press"
import { Button } from "@/components/ui/button"
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "@/components/ui/context-menu"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { cn } from "@/lib/utils"

/**
 * Where the "…" button shows: while the pointer is over its row, while it or anything in its
 * row has keyboard focus, and while its menu (or the row's right-click menu) is open.
 * Hidden otherwise, but still in the tab order.
 */
const REVEAL =
  "opacity-0 group-hover/row:opacity-100 group-has-focus-visible/row:opacity-100 group-data-popup-open/row:opacity-100 focus-visible:opacity-100 data-popup-open:opacity-100"

/**
 * Where the focus goes when a row's menu closes. Closed from the keyboard (Escape, or an item
 * chosen with Enter): back to the "…" button, which then shows, since its focus is the
 * keyboard's. Closed with the mouse (an item clicked, a click elsewhere): to the row's own
 * link, which is always shown: the "…" button is hidden while the pointer is away, and a
 * focus left on it would sit on something nobody can see. Magpie returns the focus to the
 * button on Escape only and otherwise lets it fall to the page; here it stays in the row, so
 * the next Tab goes on from there.
 */
function focusAfterClose(button: HTMLElement | null, closeType: string): boolean | HTMLElement {
  if (closeType === "keyboard" || button === null) return true
  const row = button.closest<HTMLElement>("[data-row-menu-row]")
  const link = row?.querySelector<HTMLElement>("a[href], button:not([data-row-menu])")
  return link ?? true
}

/**
 * The button's pill (on hover and while open) is painted on its face, not on the button: the
 * menu is placed against the button, which holds still when pressed (index.css,
 * `data-press-anchor`), and the face, pill and dots together, gives as a pressed icon button
 * always has.
 */
const PILL_OFF_THE_BUTTON =
  "hover:bg-transparent aria-expanded:bg-transparent data-popup-open:bg-transparent"
const PILL_ON_THE_FACE =
  "size-full rounded-[inherit] group-hover/button:bg-pill group-aria-expanded/button:bg-pill group-data-popup-open/button:bg-pill"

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
  const button = useRef<HTMLButtonElement>(null)
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        faceClassName={PILL_ON_THE_FACE}
        render={
          <Button
            ref={button}
            variant="ghost"
            size="icon"
            aria-label={label}
            data-row-menu
            className={cn(PILL_OFF_THE_BUTTON, !alwaysShown && REVEAL, className)}
          />
        }
      >
        <DotsIcon />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        finalFocus={(closeType) =>
          alwaysShown ? true : focusAfterClose(button.current, closeType)
        }
      >
        {items}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** The element an event came from, when it is one. */
const elementOf = (target: EventTarget | null) => (target instanceof Element ? target : null)

/**
 * A row whose actions are in a menu: the "…" button at its end, and the same menu on a
 * right-click anywhere on the row. `render` is the row's element (an <li>, say), which
 * gets the row's classes and data attributes from the caller. A press on the row where
 * nothing of its own is goes to the control marked `data-row-primary` in it, if any
 * (row-press.ts).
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
  // Where the main button last went down on the row (or on what the row opened); read once, by
  // the click that ends that press. Any other button clears it: the right-click that opens the
  // row's menu leaves nothing for the press that closes it, which goes down on the menu's
  // backdrop, where the row does not hear it.
  const began = useRef<Element | null>(null)
  return (
    <ContextMenu>
      <ContextMenuTrigger
        render={render}
        data-row-menu-row
        onPointerDown={(event) => {
          began.current = event.button === 0 ? elementOf(event.target) : null
        }}
        onClick={(event) => {
          const press = {
            button: event.button,
            detail: event.detail,
            metaKey: event.metaKey,
            ctrlKey: event.ctrlKey,
            shiftKey: event.shiftKey,
            altKey: event.altKey,
            defaultPrevented: event.defaultPrevented,
            target: elementOf(event.target),
            began: began.current,
          }
          // Cleared first: the click given to the primary below comes back through here.
          began.current = null
          if (!goesToPrimary(press, event.currentTarget)) return
          event.currentTarget.querySelector<HTMLElement>(`[${PRIMARY}]`)?.click()
        }}
      >
        {children}
        <RowMenuButton label={label} items={items} className={menuClassName} />
      </ContextMenuTrigger>
      <ContextMenuContent>{items}</ContextMenuContent>
    </ContextMenu>
  )
}
