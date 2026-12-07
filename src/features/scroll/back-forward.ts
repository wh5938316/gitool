import type { RouterHistory } from "@tanstack/react-router"

import { somethingOver } from "@/components/modal-state"

/**
 * Back and forward from the mouse and the keyboard (Magpie's rule 14, its backforward.js):
 * the mouse's back and forward buttons, ⌘[ and ⌘], and Escape act on the back control the
 * page shows (`[data-back]`, visible and enabled), as a click on it would. gitool keeps no
 * history of its own: forward goes back to where a back came from, as long as nothing else
 * moved in between.
 *
 * Nothing happens while something is open over the page (a dialog, the drawer, a menu, a
 * list of options, a popover; also while one is still closing, so the Escape that closed it
 * is never taken as a second one), nor for a key typed into a text field. The side buttons'
 * presses are always taken, so the web view never navigates on its own.
 */

const shown = (element: HTMLElement) =>
  element.getClientRects().length > 0 &&
  !element.matches(":disabled, [aria-disabled=true]") &&
  element.closest("[inert]") === null

const backControl = () =>
  [...document.querySelectorAll<HTMLElement>("[data-back]")].find((control) => shown(control))

const typing = (target: EventTarget | null) =>
  target instanceof Element &&
  target.closest("input, textarea, select, [contenteditable]:not([contenteditable=false])") !== null

/** Back is -1, forward 1: the mouse's side buttons as WebKit numbers them, and ⌘[ / ⌘]. */
const SIDE_BUTTONS: Record<number, -1 | 1> = { 3: -1, 4: 1 }
const BRACKETS: Record<string, -1 | 1> = { "[": -1, "]": 1 }

let installed = false

/** `history`: the router's, to tell where the page is; `go`: navigates to an href. */
export function watchBackForward(history: RouterHistory, go: (href: string) => void) {
  if (installed) return
  installed = true
  const here = () => history.location.href
  /** Where each back came from, newest last, with where it went (to tell if we moved since). */
  let ahead: Array<{ at: string; from: string }> = []

  const plan = (direction: -1 | 1): (() => void) | undefined => {
    if (somethingOver()) return undefined
    if (direction < 0) {
      const control = backControl()
      if (control === undefined) return undefined
      return () => {
        const from = here()
        control.click()
        // Where it went, once the navigation has been committed.
        requestAnimationFrame(() => {
          const at = here()
          if (at !== from) ahead.push({ at, from })
        })
      }
    }
    const next = ahead.at(-1)
    if (next === undefined) return undefined
    if (next.at !== here()) {
      ahead = []
      return undefined
    }
    return () => {
      ahead.pop()
      go(next.from)
    }
  }

  window.addEventListener(
    "mousedown",
    (event) => {
      if (SIDE_BUTTONS[event.button] !== undefined) event.preventDefault()
    },
    true
  )
  window.addEventListener(
    "mouseup",
    (event) => {
      const direction = SIDE_BUTTONS[event.button]
      if (direction === undefined) return
      event.preventDefault()
      plan(direction)?.()
    },
    true
  )
  window.addEventListener("keydown", (event) => {
    if (event.defaultPrevented || event.repeat || event.shiftKey || event.ctrlKey) return
    if (typing(event.target)) return
    const direction =
      event.key === "Escape" && !event.metaKey && !event.altKey
        ? -1
        : event.metaKey && !event.altKey
          ? BRACKETS[event.key]
          : undefined
    if (direction === undefined) return
    // Escape closes an open tooltip first (a pointer resting on a control).
    if (event.key === "Escape" && document.querySelector("[data-slot=tooltip-content]") !== null)
      return
    // Escape only goes back; forward is ⌘] and the forward button.
    const act = plan(direction)
    if (act === undefined) return
    event.preventDefault()
    act()
  })
}
