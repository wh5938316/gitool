/**
 * The commit dialog's two helps for its message, as plain functions (no DOM): ⌘↩ presses the
 * dialog's Commit button, and a first line past 72 characters shows its length.
 */

/** The keys of the shortcut, as the button's tooltip shows them. */
export const COMMIT_SHORTCUT_KEYS = "⌘↩"
/** The same for `aria-keyshortcuts`. */
export const COMMIT_SHORTCUT_ARIA = "Meta+Enter"

/** What of a key press decides it (a DOM `KeyboardEvent` has all of it). */
export type KeyPress = {
  key: string
  metaKey: boolean
  ctrlKey: boolean
  altKey: boolean
  shiftKey: boolean
  repeat: boolean
  isComposing: boolean
  /** Legacy, read for one case: WebKit's key that ends a composition says 229 here. */
  keyCode: number
}

/**
 * Whether a key press is ⌘↩: Return (or the keypad's Enter) with ⌘ and no other modifier. Not
 * while an input method composes, including the press that ends the composition, which WebKit
 * sends after `compositionend` with `isComposing` already false and `keyCode` 229. Not a key held
 * down and repeating: one press, one commit at most. Plain Return goes on starting a new line.
 */
export function isCommitShortcut(press: KeyPress): boolean {
  if (press.key !== "Enter") return false
  if (!press.metaKey || press.ctrlKey || press.altKey || press.shiftKey) return false
  if (press.repeat) return false
  return !press.isComposing && press.keyCode !== 229
}

/**
 * Where the keyboard's focus is in the commit dialog: in the message box, on no control (the
 * dialog itself), or on another control (a button, a link, a fold's toggle, a field).
 */
export type FocusPlace = "message" | "dialog" | "control"

/**
 * Whether a key press presses Commit: ⌘↩ with the focus in the message box, or on no control,
 * as after a click on a fold's toggle (on the Mac a click does not focus a button, and the dialog
 * takes the focus). Not on another control: a button, a link or a fold has its own Return, and
 * ⌘↩ on Cancel that commits would surprise.
 */
export function pressesCommit(press: KeyPress, place: FocusPlace): boolean {
  return place !== "control" && isCommitShortcut(press)
}

/** How long a commit's first line may be before it is shown counted (lists cut it short). */
export const SUMMARY_LIMIT = 72

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" })

/**
 * The first line's length as a person counts it: a Chinese character, an emoji (a family of
 * four, a flag) or a letter with its accent is one, not its UTF-16 length. The first line is the
 * one git will take: blank lines before it are dropped, and spaces after it, as git does.
 */
export function summaryLength(message: string): number {
  const first = message.split("\n").find((line) => line.trim() !== "") ?? ""
  return [...graphemes.segment(first.trimEnd())].length
}

/** The first line's length when it is past the limit (the count to show), or null. */
export function summaryOverLimit(message: string): number | null {
  const length = summaryLength(message)
  return length > SUMMARY_LIMIT ? length : null
}
