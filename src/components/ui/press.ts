import type { BaseUIEvent } from "@base-ui/react/types"
import type * as React from "react"

/**
 * How a popup's trigger (a menu's button, a select) behaves under the mouse: as Magpie's do.
 *
 * It opens, and closes again, when the button comes up (the click), never when it goes down.
 * Base UI's Menu and Select open on mousedown; Magpie binds `onclick`, and the owner saw the
 * difference: the press shrinks the button, a menu placed by the shrunk button moves when it
 * springs back. These handlers keep Base UI's own handlers out of a mouse or pen press on the
 * trigger, pointerdown as well as mousedown: Base UI ignores the click of a press it saw go down
 * (`useClick`), so the click that follows is what toggles the popup, as the keyboard's Enter
 * and Space already did. Any button counts, not only the main one: a right-click Base UI saw
 * go down would make the next left click count as that press's and do nothing.
 *
 * Unchanged: the keyboard (Enter, Space, the arrow keys), touch (Base UI opens a touch press on
 * its release already) and right-click menus. Gone: pressing, dragging onto an item and
 * letting go to pick it, since nothing is open while the button is down.
 *
 * `preventBaseUIHandler` marks the event, and the mark stays on it as it bubbles: Base UI
 * handlers of the same event on elements around the trigger are skipped too. Around today's
 * triggers that is a drawer's dismissal bookkeeping (it acts only on a press whose default was
 * prevented, which these never do) and a row's right-click menu (it listens to `contextmenu`).
 *
 * The other half of keeping the popup still is in index.css: the element the popup is placed
 * against never scales when pressed; what is inside it does (`mp-press-inside` for a select,
 * `data-press-anchor` and its face for a menu's button, whose pill must give itself).
 */

/** The pointer of the last press on a trigger: a touch's mousedown is left to Base UI. */
let lastPointer = ""

export const OPEN_ON_RELEASE = {
  onPointerDown(event: BaseUIEvent<React.PointerEvent<HTMLElement>>) {
    lastPointer = event.pointerType
    if (event.pointerType !== "touch") event.preventBaseUIHandler()
  },
  onMouseDown(event: BaseUIEvent<React.MouseEvent<HTMLElement>>) {
    if (lastPointer !== "touch") event.preventBaseUIHandler()
  },
}
