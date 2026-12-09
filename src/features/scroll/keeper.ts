import { readerScrolls, readerStops, readerTurn, watchTheReader } from "@/features/scroll/reader"

/**
 * A page that holds still (Magpie's rules 1 to 3, docs/ui-magpie-reference.md), for one
 * scrolling view (`PageView`):
 *
 * 1. A click never scrolls the page: what was clicked is held where it was for a while
 *    (4 s), whatever comes in or goes around it. A view at its top when clicked stays at
 *    its top. When what the click did leaves the page too short to keep it there, the view
 *    keeps room at its foot, room that goes as the reader scrolls back up.
 * 2. Typing never moves the page: a scroll that is not the reader's is put back.
 * 3. After data loads (the first read, a live refresh while agents commit) the reader stays
 *    where they were: the rows they were looking at stay where they were on screen, whatever
 *    was added or taken away above them. A view at its top stays at its top. Leaving the page
 *    and coming back (to a branch and back) finds it where it was left, once its rows are in.
 *
 * Every scroll that is not the reader's (see reader.ts) is put back: a field focused by
 * code, the browser clamping a page that went short for a moment. Places are measured as
 * laid out (offsets), not as drawn, so a page still sliding in, or a button pressing in,
 * moves nothing.
 *
 * The browser's own scroll anchoring is off on the view (index.css): it would move the view
 * first, by an anchor of its own choosing, and leave the keeper nothing to correct, so two
 * would keep the place and could disagree.
 *
 * Magpie keeps one more thing this does not: a run of scrolls put back the same way is taken
 * as the reader's (for macOS 13's WebKit, which scrolled under wheels it never reported).
 * gitool runs on current macOS, whose WebKit reports them.
 */

/** How long a click holds what was clicked in place. */
const HOLD_MS = 4000
/** How long a remembered place waits for the rows it names to come in. */
const RESTORE_MS = 10_000
/** Rows remembered as where the reader is: the first one in view and the next few. */
const ANCHORS = 3

/** Where a view was left, by route, for coming back to it. */
type Left = { scrollTop: number; anchors: Array<{ key: string; offset: number }> }
const leftAt = new Map<string, Left>()

/** Where `element` is laid out in `view`'s content, from its top (transforms left out). */
function layoutTop(view: HTMLElement, element: HTMLElement): number {
  let top = 0
  let node: HTMLElement = element
  for (;;) {
    top += node.offsetTop
    const parent: Element | null = node.offsetParent
    if (parent === view || !(parent instanceof HTMLElement)) return top
    if (!view.contains(parent)) return Number.NaN
    node = parent
  }
}

/** Where `element` is in `view`'s window: its top, less what is scrolled away. */
const onScreen = (view: HTMLElement, element: HTMLElement) =>
  layoutTop(view, element) - view.scrollTop

const shown = (element: HTMLElement) => element.isConnected && element.offsetParent !== null

type Held = {
  chain: Array<{ element: HTMLElement; offset: number }>
  until: number
  /** The view was at its top when clicked. */
  top: boolean
}

type Anchor = { element: HTMLElement; key: string; offset: number }

/**
 * What a keeper heard and did, for a self-test that asks (`trace`): each entry has the page
 * time, what woke it (`why`), whether the scroll was the reader's, and what it did with what
 * numbers. Nothing is recorded unless a test sets `trace`.
 */
export type KeeperEvent = {
  atMs: number
  why: "rows" | "resize" | "scroll" | "click" | "hold-frame" | "start" | "leave"
  reader: boolean
  /** The view's scrollTop when it woke, and after it was done. */
  from: number
  to: number
  /** What it did: pinned to an anchor, put back to where the reader was, held a click, restored. */
  did: "pinned" | "put-back" | "held" | "restored" | "nothing" | "reader" | "left" | "waiting"
  /** The anchor used: its key, its offset as remembered, where it was found, how far it moved. */
  anchor?: { key: string; offset: number; found: number; moved: number }
  /** Anchors as remembered after a `leave`. */
  anchors?: Array<{ key: string; offset: number }>
  scrollHeight: number
}

const TRACE_LIMIT = 400

const keepers = new WeakMap<HTMLElement, ScrollKeeper>()

/** The keeper of the view `element` is in, if it is in one. */
export function keeperOf(element: Element | null): ScrollKeeper | undefined {
  const view = element?.closest<HTMLElement>("[data-page-view]")
  return view === null || view === undefined ? undefined : keepers.get(view)
}

export class ScrollKeeper {
  readonly view: HTMLElement
  private readonly content: HTMLElement
  private readonly room: HTMLElement
  private readonly memoryKey: string | undefined
  /** Where the reader left the view: its scrollTop and the rows in view then. */
  private readerAt = 0
  private anchors: Array<Anchor> = []
  private held: Held | undefined
  private holding = 0
  private restoring: (Left & { until: number }) | undefined
  private purposeUntil = 0
  private leaving = 0
  private readonly stops: Array<() => void> = []
  /** For the self-test: scrolls put back, holds applied, restores done. */
  readonly stats = { putBack: 0, held: 0, pinned: 0, restored: 0 }
  /** For the self-test: set to an array to have every wake-up recorded in it. */
  trace: Array<KeeperEvent> | undefined
  /** What woke the keeper this time, for `trace`. */
  private why: KeeperEvent["why"] = "start"

  constructor(view: HTMLElement, content: HTMLElement, room: HTMLElement, memoryKey?: string) {
    watchTheReader()
    watchClicks()
    this.view = view
    this.content = content
    this.room = room
    this.memoryKey = memoryKey
    keepers.set(view, this)
    const left = memoryKey === undefined ? undefined : leftAt.get(memoryKey)
    if (left !== undefined) this.restoring = { ...left, until: performance.now() + RESTORE_MS }
    const onScroll = () => {
      this.why = "scroll"
      this.scrolled()
    }
    view.addEventListener("scroll", onScroll, { passive: true })
    this.stops.push(() => {
      view.removeEventListener("scroll", onScroll)
    })
    // Laid out, not yet painted: what changed size or came and went is put right before
    // anyone sees it.
    const sizes = new ResizeObserver(() => {
      this.why = "resize"
      this.laidOut()
    })
    sizes.observe(content)
    sizes.observe(view)
    const rows = new MutationObserver(() => {
      this.why = "rows"
      this.laidOut()
    })
    rows.observe(content, { childList: true, subtree: true })
    this.stops.push(
      () => {
        sizes.disconnect()
      },
      () => {
        rows.disconnect()
      }
    )
    this.laidOut()
  }

  /** Remembers where the view was left, and stops. */
  dispose() {
    if (this.memoryKey !== undefined && this.restoring === undefined) {
      this.measureAnchors()
      leftAt.set(this.memoryKey, {
        scrollTop: this.view.scrollTop,
        anchors: this.anchors.map(({ key, offset }) => ({ key, offset })),
      })
    }
    cancelAnimationFrame(this.holding)
    cancelAnimationFrame(this.leaving)
    for (const stop of this.stops.splice(0)) stop()
    keepers.delete(this.view)
  }

  /**
   * A scroll code makes because the reader asked for it (the pill's Scroll to top): the
   * view's scrolls are the reader's for `ms`; call `arrived` once it stands still.
   */
  scrollOnPurpose(ms: number) {
    this.purposeUntil = performance.now() + ms
    this.held = undefined
    this.restoring = undefined
  }

  /** A scroll asked for is done: where it left the view is where the reader is now. */
  arrived() {
    this.purposeUntil = 0
    this.leave()
  }

  private readersScroll() {
    return readerTurn() || performance.now() < this.purposeUntil
  }

  /** The anchors as remembered now, for the self-test. */
  anchorsNow(): Array<{ key: string; offset: number }> {
    return this.anchors.map(({ key, offset }) => ({ key, offset }))
  }

  private note(
    from: number,
    did: KeeperEvent["did"],
    extra: Pick<KeeperEvent, "anchor" | "anchors"> = {}
  ) {
    const trace = this.trace
    if (trace === undefined || trace.length >= TRACE_LIMIT) return
    trace.push({
      atMs: Math.round(performance.now()),
      why: this.why,
      reader: this.readersScroll(),
      from,
      to: this.view.scrollTop,
      did,
      ...extra,
      scrollHeight: this.view.scrollHeight,
    })
  }

  private scrolled() {
    if (this.readersScroll()) {
      this.note(this.view.scrollTop, "reader")
      this.held = undefined
      this.restoring = undefined
      this.fitRoom()
      // Where the reader is, measured once a frame however many scrolls it hears.
      if (this.leaving === 0)
        this.leaving = requestAnimationFrame(() => {
          this.leaving = 0
          this.leave()
        })
      return
    }
    // Not the reader's: a field focused by code, a clamp. Put back.
    if (this.held !== undefined) this.hold()
    else this.backToReader()
  }

  /** Something in the view changed size, or rows came or went. */
  private laidOut() {
    if (this.readersScroll()) {
      this.note(this.view.scrollTop, "reader")
      return
    }
    if (this.held !== undefined && performance.now() < this.held.until) this.hold()
    else if (this.restoring !== undefined) this.restore()
    else this.backToReader()
  }

  /** The reader is here: remember it. */
  private leave() {
    this.readerAt = this.view.scrollTop
    this.measureAnchors()
    const why = this.why
    this.why = "leave"
    this.note(this.readerAt, "left", { anchors: this.anchorsNow() })
    this.why = why
    if (this.memoryKey !== undefined)
      leftAt.set(this.memoryKey, {
        scrollTop: this.readerAt,
        anchors: this.anchors.map(({ key, offset }) => ({ key, offset })),
      })
  }

  /**
   * The rows in view, from the first whose foot is below the view's top: what stays where it
   * is when the page changes around it. None at the top: a view at its top stays there.
   */
  private measureAnchors() {
    this.anchors = []
    if (this.view.scrollTop < 1) return
    const rows = this.view.querySelectorAll<HTMLElement>("[data-scroll-key]")
    // Rows are in the order they are laid out: find the first in view by halves, so a list
    // of hundreds costs a handful of measurements.
    let low = 0
    let high = rows.length
    while (low < high) {
      const middle = (low + high) >> 1
      const row = rows[middle]
      if (row !== undefined && onScreen(this.view, row) + row.offsetHeight <= 0) low = middle + 1
      else high = middle
    }
    for (let index = low; index < rows.length && this.anchors.length < ANCHORS; index += 1) {
      const row = rows[index]
      const key = row?.dataset["scrollKey"]
      if (row === undefined || key === undefined || !shown(row)) continue
      this.anchors.push({ element: row, key, offset: onScreen(this.view, row) })
    }
  }

  private maxTop() {
    return Math.max(0, this.view.scrollHeight - this.view.clientHeight)
  }

  /** Scrolls to `top` (a whole pixel: WebKit drops the fraction) unless it is there. */
  private scrollTo(top: number) {
    const want = Math.round(Math.max(0, Math.min(top, this.maxTop())))
    if (Math.abs(this.view.scrollTop - want) < 0.5) return false
    this.view.scrollTop = want
    return true
  }

  /** A row remembered as where the reader is, found again if it was drawn anew. */
  private find(anchor: { key: string; element?: HTMLElement }): HTMLElement | undefined {
    if (anchor.element !== undefined && shown(anchor.element)) return anchor.element
    const found = this.view.querySelector<HTMLElement>(
      `[data-scroll-key="${CSS.escape(anchor.key)}"]`
    )
    return found !== null && shown(found) ? found : undefined
  }

  /** Puts the view back where the reader left it: their rows where they were on screen. */
  private backToReader() {
    const from = this.view.scrollTop
    for (const anchor of this.anchors) {
      const element = this.find(anchor)
      if (element === undefined) continue
      anchor.element = element
      const found = onScreen(this.view, element)
      const moved = found - anchor.offset
      const pinned = Math.abs(moved) >= 1 && this.scrollTo(this.view.scrollTop + moved)
      if (pinned) this.stats.pinned += 1
      this.readerAt = this.view.scrollTop
      if (this.trace !== undefined)
        this.note(from, pinned ? "pinned" : "nothing", {
          anchor: { key: anchor.key, offset: anchor.offset, found, moved },
        })
      return
    }
    const putBack = this.scrollTo(this.readerAt)
    if (putBack) this.stats.putBack += 1
    if (this.trace !== undefined) this.note(from, putBack ? "put-back" : "nothing")
  }

  /** Coming back to the page: to the rows it was left at, once they are in. */
  private restore() {
    const left = this.restoring
    if (left === undefined) return
    if (performance.now() > left.until) {
      this.restoring = undefined
      return
    }
    let want: number | undefined
    for (const anchor of left.anchors) {
      const element = this.find(anchor)
      if (element === undefined) continue
      want = layoutTop(this.view, element) - anchor.offset
      break
    }
    // Rows remembered but none in yet: wait for them (the list is still loading).
    if (want === undefined && left.anchors.length > 0) {
      this.note(this.view.scrollTop, "waiting")
      return
    }
    want ??= left.scrollTop
    // Not tall enough yet to get there: wait for more to come in.
    if (want > this.maxTop() + 0.5) {
      this.note(this.view.scrollTop, "waiting")
      return
    }
    const from = this.view.scrollTop
    this.scrollTo(want)
    this.note(from, "restored")
    this.restoring = undefined
    this.stats.restored += 1
    this.leave()
  }

  /** A click in this view on `target` (or in a menu its `target` opened). */
  clicked(target: HTMLElement) {
    readerStops()
    this.why = "click"
    // A scroll made just before the click that the page has not heard of yet is not the
    // reader's: put it back first.
    if (this.held !== undefined) this.hold()
    else this.backToReader()
    const chain: Held["chain"] = []
    for (
      let node: HTMLElement | null = target;
      node !== null && node !== this.view;
      node = node.parentElement
    ) {
      for (const candidate of [node, node.previousElementSibling, node.nextElementSibling])
        if (candidate instanceof HTMLElement && shown(candidate))
          chain.push({ element: candidate, offset: onScreen(this.view, candidate) })
    }
    this.restoring = undefined
    if (chain.length === 0) return
    this.held = { chain, until: performance.now() + HOLD_MS, top: this.view.scrollTop < 1 }
    cancelAnimationFrame(this.holding)
    const keep = () => {
      if (this.held === undefined || performance.now() > this.held.until) {
        this.held = undefined
        this.leave()
        return
      }
      this.why = "hold-frame"
      this.hold()
      this.holding = requestAnimationFrame(keep)
    }
    this.holding = requestAnimationFrame(keep)
  }

  /** Keeps what was clicked where it was. */
  private hold() {
    const held = this.held
    if (held === undefined) return
    // What can be seen: an empty part has no height and would hold nothing.
    const part =
      held.chain.find(({ element }) => shown(element) && element.offsetHeight > 0) ??
      held.chain.find(({ element }) => shown(element))
    if (part === undefined) return
    const moved = onScreen(this.view, part.element) - part.offset
    if (Math.abs(moved) >= 1) {
      const from = this.view.scrollTop
      let want = this.view.scrollTop + moved
      const max = this.maxTop()
      // A view at its top stays there: a line come in above what was clicked moves it down
      // rather than the view, as long as it stays under the pointer.
      if (held.top && want > 0 && Math.abs(moved) < part.element.offsetHeight) want = 0
      if (want > max && held.top) want = max
      // Room at the foot, while a third of the window still shows the page; never a blank one.
      if (want > max && this.contentEnd() - want >= this.view.clientHeight / 3)
        this.setRoom(want + this.view.clientHeight - this.contentEnd())
      if (this.scrollTo(want)) this.stats.held += 1
      this.note(from, "held", {
        anchor: { key: "(clicked)", offset: part.offset, found: part.offset + moved, moved },
      })
    }
    this.fitRoom()
    this.readerAt = this.view.scrollTop
  }

  /** Where the content ends, the room left out. */
  private contentEnd() {
    return this.content.offsetTop + this.content.offsetHeight
  }

  private setRoom(px: number) {
    this.room.style.height = `${Math.max(0, Math.round(px))}px`
  }

  /** Only as much room as keeps the view where it is; none at the top. */
  private fitRoom() {
    const room = this.room.offsetHeight
    if (room === 0) return
    const wanted =
      this.view.scrollTop < 1
        ? 0
        : Math.min(room, this.view.scrollTop + this.view.clientHeight - this.contentEnd())
    this.setRoom(wanted)
  }
}

let clicksWatched = false

/**
 * One listener for every view: a click is taken where the reader left its view, and what was
 * clicked is held. A pick in a menu (drawn outside every view) is a click on what opened it,
 * which stays put while what it changes comes in around it.
 */
function watchClicks() {
  if (clicksWatched) return
  clicksWatched = true
  document.addEventListener(
    "click",
    (event) => {
      const target = event.target
      if (!(target instanceof HTMLElement)) return
      const inPopup = target.closest("[role=menu], [role=listbox], [data-slot=popover-content]")
      const at =
        inPopup === null
          ? target
          : document.querySelector<HTMLElement>("[data-page-view] [data-popup-open]")
      if (at === null) return
      keeperOf(at)?.clicked(at)
    },
    true
  )
}

/** Opens the reader's window for a scroll a self-test makes as a person would. */
export { readerScrolls }
