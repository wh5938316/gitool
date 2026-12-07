/**
 * An inner box that scrolls (a list inside a page, the sidebar's list, a drawer's body)
 * keeps the wheel at its ends only while it really overflows (Magpie's rule 4, its `holds`):
 * each box between the pointer and the page that scrolls vertically is marked `.holds` while
 * its content is taller than it, and index.css gives `.holds` `overscroll-behavior-y:
 * contain`. Not one rule for every box: a box told to contain holds the wheel even when it
 * has nothing to scroll (in Chromium; WebKit has varied), so a short list would stop the page
 * under it.
 *
 * Marking reads each box's size and style, which lays the page out if anything changed since
 * the last frame. While a diff scrolls, a wheel event comes every frame and its rows are
 * swapped every frame, so marking on each event would lay the page out on the path that has
 * to stay fast. So it is done:
 * - once per wheel gesture: a wheel within GESTURE_MS of the last one is the same gesture,
 *   whose boxes were marked when it began (or when the pointer came over them);
 * - for a pointer coming over something, only while no wheel gesture is going on (rows
 *   passing under a still pointer as the page scrolls are no news);
 * - after the frame has been drawn, when the layout is clean and reading it costs nothing,
 *   for the latest place the pointer came to.
 * The pointer comes over a box before the wheel turns in it, so the box is marked by then.
 */
const GESTURE_MS = 250

/** For the self-test: how many marking passes ran, and how many boxes they measured. */
export const holdsStats = { passes: 0, boxes: 0 }

function mark(from: Element) {
  holdsStats.passes += 1
  for (
    let box: Element | null = from;
    box !== null && !box.matches("[data-page-view], body");
    box = box.parentElement
  ) {
    holdsStats.boxes += 1
    const overflows =
      box.scrollHeight > box.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(box).overflowY)
    box.classList.toggle("holds", overflows)
  }
}

let lastWheel = Number.NEGATIVE_INFINITY
let latest: Element | null = null
let scheduled = false

/** Marks the boxes around `target` once the frame now being made has been drawn. */
function markSoon(target: EventTarget | null) {
  if (!(target instanceof Element)) return
  latest = target
  if (scheduled) return
  scheduled = true
  requestAnimationFrame(() => {
    setTimeout(() => {
      scheduled = false
      const from = latest
      latest = null
      if (from?.isConnected === true) mark(from)
    }, 0)
  })
}

function onWheel(event: WheelEvent) {
  const now = performance.now()
  const sameGesture = now - lastWheel < GESTURE_MS
  lastWheel = now
  if (!sameGesture) markSoon(event.target)
}

function onPointerOver(event: PointerEvent) {
  if (performance.now() - lastWheel < GESTURE_MS) return
  markSoon(event.target)
}

let installed = false
const passive = { capture: true, passive: true } as const

/** Marks inner scrollers as the pointer goes over them, once per page load. */
export function watchInnerScrollers() {
  if (installed) return
  installed = true
  window.addEventListener("pointerover", onPointerOver, passive)
  window.addEventListener("wheel", onWheel, passive)
}

/** For a self-test measuring what the marking costs: takes it away for good. */
export function stopWatchingInnerScrollers() {
  window.removeEventListener("pointerover", onPointerOver, passive)
  window.removeEventListener("wheel", onWheel, passive)
}
