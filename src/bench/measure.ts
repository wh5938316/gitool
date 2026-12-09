/** Frame-time statistics for one stretch of animation. Times are in milliseconds. */
export type FrameStats = {
  frames: number
  p50: number
  p95: number
  p99: number
  max: number
  /** Frames slower than 20 ms, i.e. below 50 fps. */
  over20ms: number
  /** Frames slower than 33.4 ms, i.e. below 30 fps. */
  over33ms: number
  meanFps: number
}

const SLOW_FRAME_MS = 20
const VERY_SLOW_FRAME_MS = 33.4

/** How long to wait for an animation frame before deciding none is coming. */
const FRAME_STALL_MS = 30_000

/**
 * Resolves on the next animation frame. Rejects if none arrives: a window that is
 * covered, minimised or on a sleeping display gets no frames, and a benchmark that
 * waited for them would hang instead of saying why.
 */
export function nextFrame(): Promise<number> {
  return new Promise((resolve, reject) => {
    const stalled = setTimeout(() => {
      reject(new Error(`no animation frame within ${FRAME_STALL_MS} ms; is the window visible?`))
    }, FRAME_STALL_MS)
    requestAnimationFrame((time) => {
      clearTimeout(stalled)
      resolve(time)
    })
  })
}

function percentile(sorted: ReadonlyArray<number>, fraction: number): number {
  if (sorted.length === 0) return 0
  const index = Math.min(sorted.length - 1, Math.ceil(sorted.length * fraction) - 1)
  return sorted[Math.max(0, index)] ?? 0
}

const round = (value: number) => Number(value.toFixed(2))

export function summarizeFrames(deltas: ReadonlyArray<number>): FrameStats {
  const sorted = deltas.toSorted((a, b) => a - b)
  const total = deltas.reduce((sum, delta) => sum + delta, 0)
  return {
    frames: deltas.length,
    p50: round(percentile(sorted, 0.5)),
    p95: round(percentile(sorted, 0.95)),
    p99: round(percentile(sorted, 0.99)),
    max: round(sorted.at(-1) ?? 0),
    over20ms: deltas.filter((delta) => delta > SLOW_FRAME_MS).length,
    over33ms: deltas.filter((delta) => delta > VERY_SLOW_FRAME_MS).length,
    meanFps: total === 0 ? 0 : round((deltas.length * 1000) / total),
  }
}

/**
 * Calls `step` once per animation frame, `frameCount` times, and reports how long
 * each frame took to come around. Work that `step` causes (a scroll, a render) shows
 * up as a longer gap before the next frame.
 */
export async function recordFrames(
  frameCount: number,
  step: (frame: number) => void
): Promise<FrameStats> {
  const deltas: Array<number> = []
  let last = await nextFrame()
  for (let frame = 0; frame < frameCount; frame += 1) {
    step(frame)
    const now = await nextFrame()
    deltas.push(now - last)
    last = now
  }
  return summarizeFrames(deltas)
}

/** Records frame times until `stop()` is called, for work whose length is not known. */
export function startFrameRecorder(): { stop: () => FrameStats } {
  const deltas: Array<number> = []
  let running = true
  let last: number | undefined
  const tick = (now: number) => {
    if (!running) return
    if (last !== undefined) deltas.push(now - last)
    last = now
    requestAnimationFrame(tick)
  }
  requestAnimationFrame(tick)
  return {
    stop: () => {
      running = false
      return summarizeFrames(deltas)
    },
  }
}

/** Counts elements under `root`, including those inside shadow roots. */
export function deepElementCount(root: ParentNode): number {
  let count = 0
  for (const element of root.querySelectorAll("*")) {
    count += 1
    if (element.shadowRoot !== null) count += deepElementCount(element.shadowRoot)
  }
  return count
}

/** Counts elements matching `selector` under `root`, including inside shadow roots. */
export function deepQueryCount(root: ParentNode, selector: string): number {
  let count = root.querySelectorAll(selector).length
  for (const element of root.querySelectorAll("*")) {
    if (element.shadowRoot !== null) count += deepQueryCount(element.shadowRoot, selector)
  }
  return count
}

/** Every element matching `selector` under `root`, including inside shadow roots. */
function deepQueryAll(
  root: ParentNode,
  selector: string,
  found: Array<Element> = []
): Array<Element> {
  found.push(...root.querySelectorAll(selector))
  for (const element of root.querySelectorAll("*")) {
    if (element.shadowRoot !== null) deepQueryAll(element.shadowRoot, selector, found)
  }
  return found
}

/** Heights down the viewer at which a rendered line is looked for. */
const PROBE_FRACTIONS = [0.25, 0.5, 0.75]

/**
 * How many of three heights down the middle of `scroller` have no rendered code line
 * across them: 0 is a full view, 3 is empty space where content should be.
 *
 * Works from the lines' geometry rather than hit-testing, because the viewer turns
 * pointer events off while it scrolls and a hit test would then see nothing.
 */
export function uncoveredProbes(scroller: HTMLElement): number {
  const box = scroller.getBoundingClientRect()
  const probes = PROBE_FRACTIONS.map((fraction) => box.top + box.height * fraction)
  const covered = probes.map(() => false)
  for (const line of deepQueryAll(scroller, "[data-line]")) {
    const rect = line.getBoundingClientRect()
    if (rect.height === 0) continue
    for (const [index, y] of probes.entries()) {
      if (rect.top <= y && y <= rect.bottom) covered[index] = true
    }
    if (covered.every(Boolean)) break
  }
  return covered.filter((isCovered) => !isCovered).length
}

/** True when no code line is rendered at any of the probe heights. */
export function looksBlank(scroller: HTMLElement): boolean {
  return uncoveredProbes(scroller) === PROBE_FRACTIONS.length
}

/** Text colours seen on this many visible lines are enough to tell plain from highlighted. */
const COLOR_SAMPLE_LINES = 40
/**
 * A plain-text diff shows a couple of colours at most; highlighted source shows many.
 * At or above this count the visible code counts as syntax-highlighted.
 */
export const HIGHLIGHTED_COLOR_COUNT = 4

/**
 * How many different text colours the visible code lines use. This is what tells real
 * syntax highlighting from plain text that merely rendered: a highlighter that never
 * answered leaves every token the same colour.
 */
export function distinctTextColors(scroller: HTMLElement): number {
  const box = scroller.getBoundingClientRect()
  const colors = new Set<string>()
  let sampled = 0
  for (const line of deepQueryAll(scroller, "[data-line]")) {
    const rect = line.getBoundingClientRect()
    if (rect.height === 0 || rect.bottom < box.top || rect.top > box.bottom) continue
    for (const element of [line, ...line.querySelectorAll("*")]) {
      if (element.childElementCount === 0 && element.textContent.trim().length > 0) {
        colors.add(getComputedStyle(element).color)
      }
    }
    sampled += 1
    if (sampled >= COLOR_SAMPLE_LINES) break
  }
  return colors.size
}

/** Waits until the visible code is syntax-highlighted, and reports how long that took. */
export async function waitUntilHighlighted(
  scroller: HTMLElement,
  maxFrames = 600
): Promise<{ ms: number; colors: number; highlighted: boolean }> {
  const started = performance.now()
  let colors = distinctTextColors(scroller)
  for (let frame = 0; frame < maxFrames && colors < HIGHLIGHTED_COLOR_COUNT; frame += 1) {
    await nextFrame()
    colors = distinctTextColors(scroller)
  }
  return {
    ms: round(performance.now() - started),
    colors,
    highlighted: colors >= HIGHLIGHTED_COLOR_COUNT,
  }
}

/** Waits until the viewer shows content, and reports how long that took. */
export async function waitUntilPainted(
  scroller: HTMLElement,
  maxFrames = 300
): Promise<{ ms: number; frames: number; painted: boolean }> {
  const started = performance.now()
  for (let frame = 1; frame <= maxFrames; frame += 1) {
    await nextFrame()
    if (!looksBlank(scroller))
      return { ms: round(performance.now() - started), frames: frame, painted: true }
  }
  return { ms: round(performance.now() - started), frames: maxFrames, painted: false }
}

const hundredths = (value: number) => Math.round(value * 100) / 100

/**
 * Where `target` starts, in px from the content area's left edge (`<main>`, the sidebar's right),
 * to a hundredth; null when either is not there.
 */
export function leftInContent(target: Element | null | undefined): number | null {
  const main = document.querySelector("main")
  if (target === null || target === undefined || main === null) return null
  return hundredths(target.getBoundingClientRect().left - main.getBoundingClientRect().left)
}

/**
 * Where an icon's ink starts, as `leftInContent` gives a box: its geometry's left edge (`getBBox`,
 * in the icon's grid, no stroke) less half its stroke, scaled to the box the svg is drawn in.
 * Right for an icon whose leftmost point is a round cap or join, as the arrows' is.
 */
export function inkLeftInContent(svg: SVGSVGElement | null | undefined): number | null {
  const main = document.querySelector("main")
  const stroked = svg?.querySelector("polyline, line, path")
  if (
    svg === null ||
    svg === undefined ||
    main === null ||
    stroked === null ||
    stroked === undefined
  )
    return null
  const box = svg.getBoundingClientRect()
  const grid = svg.viewBox.baseVal
  const half = Number.parseFloat(getComputedStyle(stroked).strokeWidth) / 2
  const ink = box.left + (svg.getBBox().x - half - grid.x) * (box.width / grid.width)
  return hundredths(ink - main.getBoundingClientRect().left)
}
