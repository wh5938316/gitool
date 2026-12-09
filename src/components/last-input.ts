/**
 * The last input: a key (other than a modifier alone) or a pointer. Watched from the start, so
 * that it knows the click that opened a drawer even though the drawer's rows came later.
 *
 * Two things follow it, not WebKit's own guess of `:focus-visible` (which counts a focus moved
 * by the page, with no element focused before, as the keyboard's): a tooltip opens on a focus
 * only after a key (tooltip.tsx), and the keyboard's focus ring is drawn only after a key
 * (index.css, by `<html data-input="keyboard">`). So a dialog or drawer opened with a click,
 * putting the focus on its first control, shows neither on it.
 */

export type Input = "keyboard" | "pointer"

/** The attribute on `<html>` that says the last input, for the stylesheet. */
export const INPUT_ATTRIBUTE = "data-input"

const MODIFIERS = new Set(["Alt", "Control", "Meta", "Shift"])

/** What a key press (its `key`) makes the last input: the keyboard, or nothing for a modifier alone. */
export function inputOfKey(key: string): Input | undefined {
  return MODIFIERS.has(key) ? undefined : "keyboard"
}

let last: Input = "pointer"

/** The last input now. */
export function lastInput(): Input {
  return last
}

/** Written to the document only when it changes, not at every key. */
function note(input: Input) {
  if (input === last) return
  last = input
  document.documentElement.setAttribute(INPUT_ATTRIBUTE, input)
}

let watching = false

/**
 * Starts watching the keyboard and the pointer (once; main.tsx, before anything renders), and
 * puts the starting value, the pointer's, on `<html>`.
 */
export function watchLastInput() {
  if (watching) return
  watching = true
  document.documentElement.setAttribute(INPUT_ATTRIBUTE, last)
  // Capturing, and on keydown: a Tab is noted before it moves the focus, so the control it
  // reaches is drawn with its ring.
  document.addEventListener(
    "keydown",
    (event) => {
      const input = inputOfKey(event.key)
      if (input !== undefined) note(input)
    },
    true
  )
  document.addEventListener(
    "pointerdown",
    () => {
      note("pointer")
    },
    true
  )
}
