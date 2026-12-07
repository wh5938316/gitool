import { useSyncExternalStore } from "react"

/**
 * Whether a dialog or the drawer is open (their popups carry `data-modal-popup`; Base UI marks
 * an open one `data-open` and a closing one `data-closed`). While one is, the top bar and the
 * sidebar are inert (Magpie's rule 11): nothing behind the veil takes a click or the focus. The
 * window's own title bar is the system's and still drags the window. Like Magpie, the shell
 * comes back as soon as the dialog starts closing, not after its animation.
 */
const OPEN_MODAL = "[data-modal-popup][data-open]"

export const modalOpen = () => document.querySelector(OPEN_MODAL) !== null

/**
 * Whether anything is open over the page that Escape or a back key belongs to first: a
 * dialog, the drawer, a menu, a list of options, a popover; open or still closing.
 */
export const somethingOver = () =>
  document.querySelector(
    "[data-modal-popup], [role=menu], [role=listbox], [data-slot=popover-content], [data-slot=hover-card-content]"
  ) !== null

const listeners = new Set<() => void>()
let observer: MutationObserver | undefined
let open = false
/** Set by a self-test measuring what the observer costs: none is made from then on. */
let stopped = false

/** For a self-test measuring what the observer costs: takes it away for good. */
export function stopWatchingModals() {
  stopped = true
  observer?.disconnect()
  observer = undefined
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  if (observer === undefined && !stopped) {
    open = modalOpen()
    observer = new MutationObserver(() => {
      const now = modalOpen()
      if (now === open) return
      open = now
      for (const each of listeners) each()
    })
    // Popups are portalled into <body>: their arrival and their state attributes.
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["data-open", "data-closed"],
    })
  }
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0) {
      observer?.disconnect()
      observer = undefined
    }
  }
}

/** Whether a dialog or the drawer is open, re-rendering when that changes. */
export function useModalOpen(): boolean {
  return useSyncExternalStore(subscribe, () => (observer === undefined ? modalOpen() : open))
}
