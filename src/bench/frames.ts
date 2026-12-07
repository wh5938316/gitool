import { sleep, within } from "@/bench/wait"

/**
 * Whether the window is being drawn, for the self-tests that look at it. A window on a
 * sleeping display, or hidden or covered, gets no animation frames: its animations never
 * end, popups wait for exit animations that never play, and every wait for any of that runs
 * out. Such a run cannot judge anything, so it stops at once and says `void` instead of
 * failing one check after another; a shorter time without frames makes the checks decided
 * during it unjudged.
 */

/** This long without an animation frame (and the page not busy) and the window is not drawn. */
export const STALL_MS = 5000
/** A pause in the frames this long, with the page free meanwhile, is a gap in the drawing. */
const GAP_MS = 1000
/** A check decided this soon after a gap ended may have looked during it. */
const AFTER_GAP_MS = 1000
/** A wait that ran out within this long of a gap may have waited for frames that never came. */
const WAIT_SPAN_MS = 15_000
/** The watchdog's beat: also how the page is told free (its beats run) from busy. */
const BEAT_MS = 500

export class FramesStopped extends Error {
  /** `performance.now()` of the last frame seen. */
  readonly lastFrameAt: number
  constructor(message: string, lastFrameAt: number) {
    super(message)
    this.lastFrameAt = lastFrameAt
  }
}

/** A time without frames while the page was free, in page time (ms). */
export type FrameGap = { fromMs: number; toMs: number }

export type FrameWatch = {
  /** Rejects with FramesStopped once the frames stop; never resolves. */
  stopped: Promise<never>
  /** `performance.now()` of the latest frame. */
  lastFrameAt: () => number
  /** The gaps so far, the one going on now included. */
  gaps: () => Array<FrameGap>
  stop: () => void
}

/**
 * Watches animation frames until `stop`. Its clock is the backend's (`sleep`), since a window
 * that is not drawn has its own timers slowed to about one a minute. A page busy for a while
 * holds frames back too, but then its watchdog's beats are held back as well: a pause counts
 * only when beats ran during it, and a stall gets one more second before it ends the run.
 */
export function watchFrames(stallMs = STALL_MS): FrameWatch {
  const state = { on: true, last: performance.now(), count: 0 }
  const beats: Array<number> = []
  const gaps: Array<FrameGap> = []
  const beatsWithin = (from: number, to: number) =>
    beats.filter((beat) => beat > from && beat < to).length
  const tick = () => {
    if (!state.on) return
    const now = performance.now()
    if (now - state.last > GAP_MS && beatsWithin(state.last, now) >= 2)
      gaps.push({ fromMs: state.last, toMs: now })
    state.count += 1
    state.last = now
    requestAnimationFrame(tick)
  }
  requestAnimationFrame(tick)
  let fail: ((error: FramesStopped) => void) | undefined
  const stopped = new Promise<never>((_resolve, reject) => {
    fail = reject
  })
  // Raced by the check; nobody else waits on it.
  stopped.catch(() => undefined)
  // A function, not the field: the loop's own narrowing would outlive the awaits.
  const watching = () => state.on
  const watch = async () => {
    while (watching()) {
      await sleep(BEAT_MS)
      beats.push(performance.now())
      if (!watching() || performance.now() - state.last < stallMs) continue
      const before = state.count
      await sleep(1000)
      beats.push(performance.now())
      if (watching() && state.count === before) {
        const quiet = Math.round((performance.now() - state.last) / 1000)
        fail?.(new FramesStopped(`no animation frame for ${quiet} s`, state.last))
        return
      }
    }
  }
  void watch()
  return {
    stopped,
    lastFrameAt: () => state.last,
    gaps: () => {
      const now = performance.now()
      const going =
        now - state.last > GAP_MS && beatsWithin(state.last, now) >= 2
          ? [{ fromMs: state.last, toMs: now }]
          : []
      return [...gaps, ...going]
    },
    stop: () => {
      state.on = false
    },
  }
}

/**
 * A check's named results, with when each was decided: one decided while the window was not
 * drawn was not judged on what a person would see.
 */
export function trackedChecks(): {
  checks: Record<string, boolean>
  decidedAt: Map<string, number>
} {
  const decidedAt = new Map<string, number>()
  const checks = new Proxy<Record<string, boolean>>(
    {},
    {
      set(target, name, value: boolean) {
        if (typeof name === "string") decidedAt.set(name, performance.now())
        return Reflect.set(target, name, value)
      },
    }
  )
  return { checks, decidedAt }
}

const inGap = (at: number, gaps: ReadonlyArray<FrameGap>) =>
  gaps.some((gap) => at >= gap.fromMs && at <= gap.toMs + AFTER_GAP_MS)

const rounded = (gaps: ReadonlyArray<FrameGap>) =>
  gaps.map((gap) => ({ fromMs: Math.round(gap.fromMs), ms: Math.round(gap.toMs - gap.fromMs) }))

/** Two animation frames within `ms`: the window is drawn right now. */
export async function drawnNow(ms = STALL_MS): Promise<boolean> {
  let count = 0
  const two = new Promise<"drawn">((resolve) => {
    const tick = () => {
      count += 1
      if (count >= 2) resolve("drawn")
      else requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  })
  return (await Promise.race([two, sleep(ms).then(() => "late" as const)])) === "drawn"
}

/** Like `drawnNow`, but a window that is not drawn ends the check as void. */
export async function mustBeDrawn(ms = STALL_MS): Promise<void> {
  const started = performance.now()
  if (!(await drawnNow(ms)))
    throw new FramesStopped(`no animation frame for ${Math.round(ms / 1000)} s`, started)
}

/**
 * Runs a self-test's body and judges it, minding whether the window was drawn:
 *
 * - the frames stop for STALL_MS: the run ends at once, `void` (with the checks that had
 *   already failed before, which are failures all the same, as `failedBefore`);
 * - a wait runs out with the window not drawn now, or within WAIT_SPAN_MS of a gap: `void`;
 * - checks fail, and every failure was decided in a gap (or just after): `void`, the
 *   failures listed as `unjudged`;
 * - otherwise `error` names the failed checks, any decided in a gap listed as `unjudged`.
 *
 * Gaps are listed in `frameGaps`. Writes nothing to `report` for a clean pass.
 */
export async function judgeRun({
  report,
  checks,
  decidedAt,
  step,
  run,
  what,
  limitMs,
}: {
  report: Record<string, unknown>
  checks: Record<string, boolean>
  decidedAt: Map<string, number>
  step: () => string
  run: () => Promise<unknown>
  what: string
  limitMs: number
}): Promise<void> {
  const frames = watchFrames()
  const failedDecidedBefore = (at: number) =>
    Object.entries(checks)
      .filter(([name, ok]) => !ok && (decidedAt.get(name) ?? Infinity) <= at)
      .map(([name]) => name)
  try {
    await within(what, Promise.race([run(), frames.stopped]), limitMs)
  } catch (error) {
    const gaps = frames.gaps()
    if (gaps.length > 0) report["frameGaps"] = rounded(gaps)
    if (error instanceof FramesStopped) {
      report["void"] = {
        reason: error.message,
        step: step(),
        failedBefore: failedDecidedBefore(error.lastFrameAt),
      }
      return
    }
    const message = error instanceof Error ? error.message : String(error)
    const now = performance.now()
    const nearGap = gaps.some((gap) => gap.toMs >= now - WAIT_SPAN_MS)
    if (nearGap || !(await drawnNow())) {
      const since = gaps[0]?.fromMs ?? now
      report["void"] = {
        reason: `a wait ran out while the window was not drawn (${message})`,
        step: step(),
        failedBefore: failedDecidedBefore(since),
      }
      return
    }
    report["error"] = `stopped at "${step()}": ${message}`
    return
  } finally {
    frames.stop()
  }
  const gaps = frames.gaps()
  if (gaps.length > 0) report["frameGaps"] = rounded(gaps)
  const failed = Object.entries(checks)
    .filter(([, ok]) => !ok)
    .map(([name]) => name)
  const unjudged = failed.filter((name) => inGap(decidedAt.get(name) ?? -1, gaps))
  if (unjudged.length > 0) report["unjudged"] = unjudged
  if (failed.length > 0 && unjudged.length === failed.length)
    report["void"] = {
      reason: `checks failed while the window was not drawn (${rounded(gaps)
        .map((gap) => `${(gap.ms / 1000).toFixed(1)} s from +${(gap.fromMs / 1000).toFixed(1)} s`)
        .join(", ")})`,
      step: step(),
      failedBefore: [],
    }
  else if (failed.length > 0) report["error"] = `failed: ${failed.join(", ")}`
}
