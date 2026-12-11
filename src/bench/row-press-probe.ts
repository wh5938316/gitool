import { press } from "@/bench/pointer"
import { animationsEnded, pollUntil, sleep } from "@/bench/wait"
import { PRIMARY } from "@/components/row-press"

/**
 * What the `branches`, `commits` and `sessions-ui` self-tests share to press a row where nothing
 * of its own is (row-press.ts): points on a row, what is drawn at each (`elementFromPoint`, as a
 * person's press would land there), a press on it, and whether the row's primary did its thing.
 */

/** A point in the window. */
export type Spot = { x: number; y: number }

/** What a press on a spot of a row met and did, for the report. */
export type SpotPress = {
  spot: string
  /** What was drawn there, by its tag and data attributes; null when nothing (or no spot). */
  hit: string | null
  /**
   * Whether that is in the row (not a tooltip, a pill or a drawer drawn over it, nor the page the
   * last press opened, still going) within the wait: only then was the spot pressed.
   */
  inRow: boolean
  /** Whether the row's primary did its thing after the press. */
  happened: boolean
  /** How long the spot took to be the row's, from the page being back (all of the wait if never). */
  waitedMs: number
}

/** What is drawn at a row's points, and whether every one of them is the row's. */
export type RowHits = {
  row: HTMLElement | null
  points: Array<Spot | undefined>
  hits: Array<Element | null>
  onTheRow: boolean
  waitedMs: number
}

/** How long a row's points are waited for: the page a press opened going, the row settling in. */
const ROW_WAIT_MS = 5000

/** The middle of `part`. */
export function middleOf(part: Element | null | undefined): Spot | undefined {
  if (part === null || part === undefined) return undefined
  const box = part.getBoundingClientRect()
  return { x: box.left + box.width / 2, y: box.top + box.height / 2 }
}

/** `inset` px in from `part`'s left edge, half way down. */
export function fromLeft(part: Element | null | undefined, inset: number): Spot | undefined {
  if (part === null || part === undefined) return undefined
  const box = part.getBoundingClientRect()
  return { x: box.left + inset, y: box.top + box.height / 2 }
}

/** `inset` px in from `part`'s right edge, half way down. */
export function fromRight(part: Element | null | undefined, inset: number): Spot | undefined {
  if (part === null || part === undefined) return undefined
  const box = part.getBoundingClientRect()
  return { x: box.right - inset, y: box.top + box.height / 2 }
}

/** An element as the report names it: its tag and the names of its data attributes. */
export const named = (found: Element | null) =>
  found === null
    ? null
    : found.tagName.toLowerCase() +
      [...found.attributes]
        .filter((attribute) => attribute.name.startsWith("data-"))
        .map((attribute) => `[${attribute.name}]`)
        .join("")

/** What is drawn at `spot`. */
export const hitAt = (spot: Spot) => document.elementFromPoint(spot.x, spot.y)

/** Presses the main button on what is drawn at `spot`, as a person's press there would. */
export function pressAt(spot: Spot): Element | null {
  const hit = hitAt(spot)
  if (hit instanceof HTMLElement || hit instanceof SVGElement) press(hit)
  return hit
}

/** The band at the foot of the window where the status pill shows after a press that says so. */
const PILL_BAND_PX = 72

/**
 * Brings `row` to the middle of its page's view if it is out of it or in the band the status
 * pill covers, as a reader's wheel would (the page puts back a scroll that is not the reader's):
 * a wheel event first, then the scroll.
 */
export async function intoView(row: HTMLElement | null) {
  const view = row?.closest<HTMLElement>("[data-page-view]")
  if (row === null || view === null || view === undefined) return
  const box = view.getBoundingClientRect()
  const at = row.getBoundingClientRect()
  const clear = Math.min(box.bottom, window.innerHeight - PILL_BAND_PX)
  if (at.top >= box.top && at.bottom <= clear) return
  const by = at.top - box.top - (view.clientHeight - at.height) / 2
  view.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: by }))
  view.scrollTop += by
  await sleep(300)
}

/** Whether `still` holds all through `ms` (read every 50 ms): what must not happen after a press. */
export async function holdsFor(still: () => boolean, ms = 600): Promise<boolean> {
  const until = performance.now() + ms
  while (performance.now() < until) {
    if (!still()) return false
    await sleep(50)
  }
  return still()
}

/**
 * Waits, up to `ms`, for `ready` (the page a press opened has gone: a router that says it is back
 * can still have that page on screen for a render) and for what is drawn at each of a row's
 * points to be the row's, the row and its points found again on every look (it may still be
 * settling in). What was there at the last look when the time runs out. Presses nothing: a point
 * that is not the row's is something else's, and a press there would test that instead.
 */
export async function onTheRowWithin(options: {
  row: () => HTMLElement | null
  points: (row: HTMLElement) => ReadonlyArray<Spot | undefined>
  ready?: () => boolean
  ms?: number
}): Promise<RowHits> {
  const started = performance.now()
  const look = (): RowHits => {
    const row = options.row()
    const points = row === null ? [] : [...options.points(row)]
    const hits = points.map((point) => (point === undefined ? null : hitAt(point)))
    const onTheRow =
      (options.ready?.() ?? true) &&
      row !== null &&
      hits.length > 0 &&
      hits.every((hit) => hit !== null && row.contains(hit))
    return { row, points, hits, onTheRow, waitedMs: Math.round(performance.now() - started) }
  }
  let last = look()
  await pollUntil(() => {
    last = look()
    return last.onTheRow
  }, options.ms ?? ROW_WAIT_MS)
  return last
}

/**
 * Presses each of a row's spots in turn, the row and the spot found again before each (the
 * primary's thing may have taken the page away and back, or moved the row): whether `happened`
 * came true within `ms`, and `restore` after it did. Before each, waits for `ready` (the page the
 * last press opened gone) and for the spot to be the row's (onTheRowWithin); one that is not by
 * then is not pressed and counts as not happened.
 */
export async function pressSpots(options: {
  row: () => HTMLElement | null
  spots: (row: HTMLElement) => Record<string, Spot | undefined>
  happened: () => boolean
  restore: () => Promise<void>
  ready?: () => boolean
  ms?: number
}): Promise<Array<SpotPress>> {
  const first = options.row()
  if (first === null) {
    return [{ spot: "(no row)", hit: null, inRow: false, happened: false, waitedMs: 0 }]
  }
  const ready = options.ready ?? (() => true)
  const results: Array<SpotPress> = []
  for (const spot of Object.keys(options.spots(first))) {
    // Back from the primary's thing, the list may come in a moment after the page says so, and
    // settle in from below.
    await pollUntil(() => ready() && options.row() !== null, ROW_WAIT_MS)
    await animationsEnded(1000)
    await intoView(options.row())
    const seen = await onTheRowWithin({
      row: options.row,
      points: (row) => [options.spots(row)[spot]],
      ready,
    })
    const point = seen.points[0]
    if (point !== undefined && seen.onTheRow) pressAt(point)
    const happened = seen.onTheRow && (await pollUntil(options.happened, options.ms ?? 5000))
    results.push({
      spot,
      hit: named(seen.hits[0] ?? null),
      inRow: seen.onTheRow,
      happened,
      waitedMs: seen.waitedMs,
    })
    if (happened) await options.restore()
  }
  return results
}

/**
 * Presses each of a row's `points` with its primary unmarked (withoutPrimary), once all of them
 * are the row's (onTheRowWithin; none is pressed if they are not by then), and says whether
 * `stays` held after: the control of a row's presses.
 */
export async function pressedWithoutPrimary(options: {
  row: () => HTMLElement | null
  points: (row: HTMLElement) => ReadonlyArray<Spot | undefined>
  stays: () => boolean
  ready?: () => boolean
}) {
  return withoutPrimary(options.row(), async () => {
    const seen = await onTheRowWithin(options)
    if (seen.onTheRow) for (const point of seen.points) if (point !== undefined) pressAt(point)
    return {
      hits: seen.hits.map(named),
      onTheRow: seen.onTheRow,
      waitedMs: seen.waitedMs,
      stays: seen.onTheRow && (await holdsFor(options.stays)),
    }
  })
}

/** Whether every spot was on the row and the primary did its thing for each. */
export const everyPressHappened = (presses: ReadonlyArray<SpotPress>) =>
  presses.length > 0 && presses.every((pressed) => pressed.inRow && pressed.happened)

/**
 * Runs `judge` with `row`'s primary unmarked for the moment, as on a row that has none, and marks
 * it again. Undefined when the row has no primary to unmark.
 */
export async function withoutPrimary<T>(
  row: HTMLElement | null,
  judge: () => Promise<T>
): Promise<T | undefined> {
  const primary = row?.querySelector(`[${PRIMARY}]`)
  if (primary === null || primary === undefined) return undefined
  const mark = primary.getAttribute(PRIMARY) ?? ""
  primary.removeAttribute(PRIMARY)
  try {
    return await judge()
  } finally {
    primary.setAttribute(PRIMARY, mark)
  }
}
