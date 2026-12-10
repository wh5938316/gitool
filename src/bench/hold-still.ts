import { summarizeFrames } from "@/bench/measure"
import { backend } from "@/lib/backend"
import type { MachineAsk } from "@/lib/bindings/MachineAsk"
import type { MachineAt } from "@/lib/bindings/MachineAt"

/**
 * What a menu and a dialog do while a real repository is still being read. On the samples an
 * operation's preview comes back within a few milliseconds, so the state a person sees for
 * hundreds of milliseconds on a real repository ("Checking…", the dialog before its preview)
 * never shows long enough to be looked at. These helpers hold the answers back until the check
 * lets them go, and measure what moves meanwhile.
 */

/** Answers held back until `release`; `asked` counts the previews asked meanwhile. */
export type Hold = { release: () => void; asked: () => number }

async function afterRelease<T>(answer: Promise<T>, released: Promise<void>): Promise<T> {
  // A refusal waits for the release like an answer does, without counting as unhandled meanwhile.
  answer.catch(() => undefined)
  await released
  return answer
}

/**
 * Holds the answers of operation previews (the menu's and the dialog's) until released. The
 * backend's two functions are swapped for wrappers for that long and put back on release, so
 * nothing in the app's own code knows; outside a self-test this is never called. The previews
 * themselves are asked at once, as always: only their answers wait.
 */
export function holdPreviews(): Hold {
  const { operationPreview, operationPreviews } = backend
  let asked = 0
  let open: (() => void) | undefined
  const released = new Promise<void>((resolve) => {
    open = resolve
  })
  backend.operationPreview = (repositoryId, operation, folder) => {
    asked += 1
    return afterRelease(operationPreview(repositoryId, operation, folder), released)
  }
  backend.operationPreviews = (repositoryId, operations) => {
    asked += 1
    return afterRelease(operationPreviews(repositoryId, operations), released)
  }
  return {
    asked: () => asked,
    release: () => {
      backend.operationPreview = operationPreview
      backend.operationPreviews = operationPreviews
      open?.()
    },
  }
}

/**
 * Holds the answers of another machine's requests of `kind` until released, swapped in like
 * `holdPreviews`: the requests go out at once, every other kind is answered as always.
 */
export function holdMachineAsks(kind: MachineAsk["kind"]): Hold {
  const { machineAsk } = backend
  let asked = 0
  let open: (() => void) | undefined
  const released = new Promise<void>((resolve) => {
    open = resolve
  })
  backend.machineAsk = <T>(at: MachineAt, ask: MachineAsk) => {
    if (ask.kind !== kind) return machineAsk<T>(at, ask)
    asked += 1
    return afterRelease(machineAsk<T>(at, ask), released)
  }
  return {
    asked: () => asked,
    release: () => {
      backend.machineAsk = machineAsk
      open?.()
    },
  }
}

/** What the Commits tab asked the backend, by function, since `holdCommits` or `countCommits`. */
export type CommitCalls = {
  listKey: number
  page: number
  details: number
  /** Each page asked for: which part, from where, how many. */
  pages: Array<{ kind: string; skip: number; count: number | undefined }>
}

/**
 * Counts the Commits tab's reads (the list key, pages, one commit's details) until `stop`,
 * and, while `held`, holds their answers back until `release`. Swapped in like
 * `holdPreviews`; the reads themselves go out at once.
 */
export function watchCommitReads(held: boolean): Hold & {
  calls: () => CommitCalls
  stop: () => void
} {
  const { commitListKey, commitPage, commitDetails } = backend
  const calls: CommitCalls = { listKey: 0, page: 0, details: 0, pages: [] }
  let open: (() => void) | undefined
  const released = held
    ? new Promise<void>((resolve) => {
        open = resolve
      })
    : Promise.resolve()
  const wait = <T>(answer: Promise<T>) => (held ? afterRelease(answer, released) : answer)
  backend.commitListKey = (repo, branch, base) => {
    calls.listKey += 1
    return wait(commitListKey(repo, branch, base))
  }
  backend.commitPage = (repo, range, skip, count) => {
    calls.page += 1
    calls.pages.push({ kind: range.kind, skip, count })
    return wait(commitPage(repo, range, skip, count))
  }
  backend.commitDetails = (repo, id, branch) => {
    calls.details += 1
    return wait(commitDetails(repo, id, branch))
  }
  const stop = () => {
    backend.commitListKey = commitListKey
    backend.commitPage = commitPage
    backend.commitDetails = commitDetails
    open?.()
  }
  return {
    asked: () => calls.listKey + calls.page + calls.details,
    calls: () => ({ ...calls, pages: [...calls.pages] }),
    release: () => {
      open?.()
    },
    stop,
  }
}

/** The dialog's entrance (index.css): it rises this far and grows from this scale. */
export const DIALOG_RISE_PX = 8
export const DIALOG_SCALE = 0.98
const ENTRANCE = "mp-dialog-in"

/** Whether `element` is playing the dialog's entrance. */
export const entering = (element: Element | null) =>
  element
    ?.getAnimations()
    .some(
      (animation) => animation instanceof CSSAnimation && animation.animationName === ENTRANCE
    ) ?? false

/** One animation frame of a dialog: where its top edge was drawn, and what it was doing. */
export type DialogFrame = {
  /** Since the recording started (just before the click), ms. */
  t: number
  /** Its top edge as drawn (transforms included), px; null before it is in the page. */
  top: number | null
  /** Its layout height (no transforms), px. */
  height: number | null
  entering: boolean
  /** Its preview was still being read. */
  reading: boolean
}

const tenth = (value: number) => Math.round(value * 10) / 10

/**
 * Records `target()`'s top edge on every animation frame until `stop`, which returns the
 * frames and the time between them.
 */
export function recordFrames(target: () => HTMLElement | null) {
  const frames: Array<DialogFrame> = []
  const intervals: Array<number> = []
  const started = performance.now()
  let last: number | undefined
  let on = true
  const tick = (now: number) => {
    if (!on) return
    if (last !== undefined) intervals.push(now - last)
    last = now
    const element = target()
    frames.push({
      t: tenth(now - started),
      top: element === null ? null : tenth(element.getBoundingClientRect().top),
      height: element === null ? null : element.offsetHeight,
      entering: entering(element),
      reading: element?.dataset["reading"] === "true",
    })
    requestAnimationFrame(tick)
  }
  requestAnimationFrame(tick)
  return {
    stop: () => {
      on = false
      return { frames, intervals }
    },
  }
}

export type EntranceVerdict = {
  /** Where the top edge came to rest (the last frame). */
  restTop: number | null
  shownFrames: number
  enteringFrames: number
  /** Frames after the entrance while the preview was still read: the wait was seen. */
  heldAfterEntrance: number
  /** Frames after the preview came. */
  answered: number
  /** How far the top edge moved, from its highest to its lowest, after the entrance. */
  movedAfterEntrance: number
  /** How far below its rest the top edge was drawn during the entrance, at most. */
  belowRestDuringEntrance: number
  /** How far above its rest, at most (the entrance only ever rises into place). */
  aboveRestDuringEntrance: number
  allowedDuringEntrance: number
  holds: boolean
}

/**
 * Whether a dialog's top edge held still: after its entrance it moves at most `tolerance`
 * px, and during it it is never further from where it rests than the entrance itself moves
 * it (`allowedDuringEntrance`). Only judged when the recording saw the dialog wait for its
 * preview after the entrance and then saw the preview come.
 */
export function judgeEntrance(
  frames: ReadonlyArray<DialogFrame>,
  allowedDuringEntrance: number,
  tolerance = 1
): EntranceVerdict {
  const shown = frames.filter((frame): frame is DialogFrame & { top: number } => frame.top !== null)
  const restTop = shown.at(-1)?.top ?? null
  const lastEntering = shown.findLastIndex((frame) => frame.entering)
  const during = shown.slice(0, lastEntering + 1)
  const after = shown.slice(lastEntering + 1)
  const tops = after.map((frame) => frame.top)
  const movedAfterEntrance = tops.length === 0 ? 0 : Math.max(...tops) - Math.min(...tops)
  const rest = restTop ?? 0
  const belowRestDuringEntrance = Math.max(0, ...during.map((frame) => frame.top - rest))
  const aboveRestDuringEntrance = Math.max(0, ...during.map((frame) => rest - frame.top))
  const heldAfterEntrance = after.filter((frame) => frame.reading).length
  const answered = after.filter((frame) => !frame.reading).length
  return {
    restTop,
    shownFrames: shown.length,
    enteringFrames: shown.filter((frame) => frame.entering).length,
    heldAfterEntrance,
    answered,
    movedAfterEntrance: tenth(movedAfterEntrance),
    belowRestDuringEntrance: tenth(belowRestDuringEntrance),
    aboveRestDuringEntrance: tenth(aboveRestDuringEntrance),
    allowedDuringEntrance: tenth(allowedDuringEntrance),
    holds:
      restTop !== null &&
      heldAfterEntrance > 0 &&
      answered > 0 &&
      movedAfterEntrance <= tolerance &&
      belowRestDuringEntrance <= allowedDuringEntrance + tolerance &&
      aboveRestDuringEntrance <= tolerance,
  }
}

/**
 * How far the entrance moves `element`'s top edge at most: its rise, plus what growing from
 * `DIALOG_SCALE` moves it about its transform origin (nothing when the origin is the top).
 */
export function entranceAllowance(element: HTMLElement): number {
  const originY = Number.parseFloat(getComputedStyle(element).transformOrigin.split(" ")[1] ?? "0")
  return DIALOG_RISE_PX + (1 - DIALOG_SCALE) * (Number.isFinite(originY) ? originY : 0)
}

/** The frames as lines for a report: time, top edge, height, and what the dialog was doing. */
export function framesForReport(recorded: {
  frames: ReadonlyArray<DialogFrame>
  intervals: ReadonlyArray<number>
}) {
  return {
    frames: recorded.frames.map(
      (frame) =>
        `${frame.t.toFixed(1)} ms: ${frame.top === null ? "-" : `top ${frame.top.toFixed(1)}`}${
          frame.height === null ? "" : ` h ${frame.height}`
        }${frame.entering ? " entering" : ""}${frame.reading ? " reading" : ""}`
    ),
    intervals: summarizeFrames(recorded.intervals),
    intervalsMs: recorded.intervals.map(tenth),
  }
}
