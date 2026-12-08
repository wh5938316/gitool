import type { SideLine } from "@/features/staging/lines"
import { linesBetween } from "@/features/staging/selection"

/**
 * Pressing a changed line's number switches it at once (drawn as it will be while the button is
 * down); dragging over others gives every line from the pressed one to the one under the pointer
 * the same new state, and coming back shrinks that again, down to the pressed line alone (the
 * owner's words: “应该鼠标按下就切换，拖动再回到原点，切换状态不恢复”). One stage or unstage
 * for all of them is sent when the button comes up. Only within the file it started in; over a
 * file only ticked whole it takes the whole file (the controller makes that pick).
 *
 * This is the gesture as a state machine, with no DOM in it, so that what is sent (or not) can be
 * tested; `StagingController` feeds it the pointer's events. When anything is in doubt nothing is
 * sent: let go outside the file, a pointer cancelled, the window left or hidden, Escape, or the
 * diff read again while the button was down (the lines dragged over may no longer be the ones on
 * screen).
 */

/** A drag under way: from which line of which file, over to which, and what it will make them. */
export type Drag = {
  key: string
  from: SideLine
  to: SideLine
  /** Stage (true) or unstage: the opposite of how the first line stood when it was pressed. */
  staging: boolean
  /** What the diff showed when it started (its file object): a reload ends the drag. */
  shown: unknown
}

/** What the pointer did, as the page saw it. */
export type DragEvent =
  /** It went over a changed line's number (`key` the file it belongs to). */
  | { kind: "over"; key: string; line: SideLine }
  /** The button came up: over a file (`key`), on one of its changed lines or not, or elsewhere. */
  | { kind: "release"; key: string | undefined; line: SideLine | undefined }
  /** The pointer was cancelled, the window lost focus or was hidden, or Escape was pressed. */
  | { kind: "cancel" }

/** What a drag leads to: the range to send, once; nothing while it goes on or when it is dropped. */
export type DragRange = { key: string; from: SideLine; to: SideLine; staging: boolean }

const same = (a: SideLine, b: SideLine) => a.side === b.side && a.lineNumber === b.lineNumber

/** A drag started on `from`, which stood staged or not. */
export const startDrag = (key: string, from: SideLine, staged: boolean, shown: unknown): Drag => ({
  key,
  from,
  to: from,
  staging: !staged,
  shown,
})

/**
 * One step of a drag. `shown` is what the diff shows for the drag's file now; when it is not
 * what it showed at the start, the drag is dropped. Returns the drag as it goes on (undefined
 * once it is over) and, when it ends well, the range to send: the pressed line alone when the
 * pointer is back on it (or never left it).
 */
export function stepDrag(
  drag: Drag,
  event: DragEvent,
  shown: unknown
): { drag: Drag | undefined; send: DragRange | undefined } {
  const over = { drag: undefined, send: undefined }
  if (event.kind === "cancel" || shown !== drag.shown) return over
  if (event.kind === "over") {
    // Lines of another file are passed over: a drag stays in its own file.
    if (event.key !== drag.key) return { drag, send: undefined }
    return { drag: { ...drag, to: event.line }, send: undefined }
  }
  // Let go outside the file it started in: dropped, nothing sent.
  if (event.key !== drag.key) return over
  const to = event.line ?? drag.to
  return { drag: undefined, send: { key: drag.key, from: drag.from, to, staging: drag.staging } }
}

/** Whether the pointer is off the pressed line (the drag then covers more than it). */
export const dragMoved = (drag: Drag) => !same(drag.from, drag.to)

/**
 * The changed lines a drag covers, in the order the diff shows them (`order`, the file's changed
 * lines): from its first line to where the pointer is, both taken in. Undefined when either end
 * is not among them.
 */
export const dragLines = (order: ReadonlyArray<SideLine>, drag: { from: SideLine; to: SideLine }) =>
  linesBetween(order, drag.from, drag.to)
