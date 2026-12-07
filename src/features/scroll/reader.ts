/**
 * Whose scroll is it? The page's views put back every scroll that is not the reader's
 * (keeper.ts), so every way a person scrolls has to count as theirs. After Magpie's "where
 * the reader is" (app.js): each input opens a window in which the view's scrolls are the
 * reader's. The window lasts its time or the next three frames drawn, whichever ends later
 * (at most 2 s), since a scroll is heard a frame after it happens and a slow frame would
 * otherwise put back the reader's own steps.
 *
 * - the wheel, and the coast a trackpad plays after the fingers lift (WebKit sends its
 *   scrolls with no wheel event for each): every scroll in a window keeps it open (250 ms);
 * - a touch and its fling (250 ms);
 * - the scroll keys outside a text field, and Tab (400 ms);
 * - a drag with a button held (250 ms), and a press in a view's scrollbar until it lifts;
 * - `readerScrolls(ms)` for a scroll that code makes because the reader asked for it.
 *
 * A click closes the window: what came before it is no scroll of the reader's.
 */

const FRAMES = 3
const FRAMES_MS = 2000
const SCROLL_KEYS = new Set(["PageUp", "PageDown", "Home", "End", "ArrowUp", "ArrowDown", " "])

let until = 0
let flingUntil = 0
let framesUntil = 0
let frameNo = 0
let framesCap = 0
let counting = false
/** A view whose scrollbar is held: its scrolls are the reader's until the press lifts. */
let barDrag: Element | null = null
let downAt: { x: number; y: number } | undefined

const framesOpen = () => frameNo < framesUntil && performance.now() < framesCap

function countFrames() {
  if (counting) return
  counting = true
  const tick = () => {
    frameNo += 1
    counting = framesOpen()
    if (counting) requestAnimationFrame(tick)
  }
  requestAnimationFrame(tick)
}

/** Whether a scroll now is the reader's. */
export function readerTurn(): boolean {
  return barDrag !== null || performance.now() < until || framesOpen()
}

/** Opens the reader's window for `ms` (and at least the next three frames). */
export function readerScrolls(ms: number) {
  until = Math.max(until, performance.now() + ms)
  framesUntil = frameNo + FRAMES
  framesCap = performance.now() + FRAMES_MS
  countFrames()
}

/** The reader's window shut at once (a click: what came before it was no scroll of theirs). */
export function readerStops() {
  until = 0
  flingUntil = 0
  framesUntil = 0
}

const flings = () => {
  flingUntil = performance.now() + 250
  readerScrolls(250)
}

const typing = (target: EventTarget | null) =>
  target instanceof Element &&
  target.closest("input, textarea, select, [contenteditable]:not([contenteditable=false])") !== null

/** The page view whose scrollbar is under the pointer, if any. */
function scrollbarUnder(event: PointerEvent): Element | null {
  const target = event.target
  if (!(target instanceof HTMLElement) || !target.matches("[data-page-view]")) return null
  const bar = target.offsetWidth - target.clientWidth
  return bar > 0 && event.clientX >= target.getBoundingClientRect().right - bar ? target : null
}

/** A press lifts: a scrollbar drag ends, and WebKit sends its last scrolls after the lift. */
function lift() {
  downAt = undefined
  if (barDrag === null) return
  barDrag = null
  readerScrolls(250)
}

let installed = false
const listening: Array<() => void> = []

function listen<K extends keyof WindowEventMap>(
  type: K,
  handler: (event: WindowEventMap[K]) => void,
  options: AddEventListenerOptions | boolean
) {
  window.addEventListener(type, handler, options)
  listening.push(() => {
    window.removeEventListener(type, handler, options)
  })
}

/** Listens for the reader's input, once per page load. */
export function watchTheReader() {
  if (installed) return
  installed = true
  const passive = { capture: true, passive: true } as const
  listen("wheel", flings, passive)
  listen("touchmove", () => readerScrolls(250), passive)
  listen("touchend", flings, passive)
  listen(
    "scroll",
    () => {
      if (performance.now() < flingUntil || framesOpen()) flings()
    },
    passive
  )
  listen(
    "keydown",
    (event) => {
      const scrollKey = !typing(event.target) && SCROLL_KEYS.has(event.key)
      if (scrollKey) flingUntil = Math.max(flingUntil, performance.now() + 400)
      if (scrollKey || event.key === "Tab") readerScrolls(400)
    },
    true
  )
  listen(
    "pointerdown",
    (event) => {
      downAt = { x: event.clientX, y: event.clientY }
      barDrag = scrollbarUnder(event)
    },
    passive
  )
  listen("pointerup", lift, passive)
  listen("pointercancel", lift, passive)
  listen(
    "pointermove",
    (event) => {
      if (event.buttons === 0 || downAt === undefined) return
      if (Math.hypot(event.clientX - downAt.x, event.clientY - downAt.y) > 6) readerScrolls(250)
    },
    passive
  )
}

/** For a self-test measuring what the listeners cost: takes them away for good. */
export function stopWatchingTheReader() {
  for (const stop of listening.splice(0)) stop()
}
