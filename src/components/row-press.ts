/**
 * A press on a row where nothing of its own is (its padding, the room between its parts, words
 * and marks that only show a tooltip) is a press on the row's primary control: the link or the
 * button its name is, marked `data-row-primary`. It is a second way in for the mouse only: the
 * keyboard and screen readers use the primary itself, so the row has no role, no tab stop and no
 * pointer cursor; only a faint ground under the pointer (row-menu.tsx's `PRIMARY_ROW_HOVER`). A
 * row with no primary takes no press and keeps no ground.
 *
 * The decision is here, apart from React and the DOM, so that it can be tested without either;
 * `MenuRow` (row-menu.tsx) gathers what it reads and clicks the primary.
 */

/** Marks a row's primary control. */
export const PRIMARY = "data-row-primary"
/**
 * Marks an element that does something on a click of its own and is none of what `OWN_TAGS`
 * and `OWN_ROLES` name (a `span` with its own `onClick`, say): a press there is its own.
 */
export const OWN_PRESS = "data-own-press"

/** What the decision reads of an element: what it is, and the way up to the row. */
export type PressNode = {
  /** As the DOM gives it: upper case for HTML ("BUTTON"), as written for SVG ("path"). */
  readonly tagName: string
  readonly parentElement: PressNode | null
  getAttribute(name: string): string | null
}

/** A click on a row, as far as the decision goes. */
export type RowPress = {
  /** The mouse button: 0 is the main one. */
  readonly button: number
  /** How many clicks in a row: 2 for the second click of a double click, 0 for a script's. */
  readonly detail: number
  readonly metaKey: boolean
  readonly ctrlKey: boolean
  readonly shiftKey: boolean
  readonly altKey: boolean
  readonly defaultPrevented: boolean
  /** Where the click landed. */
  readonly target: PressNode | null
  /**
   * Where the press that made it began (the main button's pointerdown, as the row saw it), or
   * null when the row saw none. A press that began on the "…" button and was let go on the
   * padding is a click on the row, as far as the browser goes; it was meant for the button.
   */
  readonly began: PressNode | null
}

/** Elements that take a click themselves. An `a` only with an address (`hasOwnAction`). */
const OWN_TAGS = new Set(["button", "input", "select", "textarea", "label", "summary", "option"])

/** Roles that take a click themselves. */
const OWN_ROLES = new Set([
  "button",
  "link",
  "menuitem",
  "menuitemcheckbox",
  "menuitemradio",
  "checkbox",
  "radio",
  "switch",
  "tab",
  "option",
  "slider",
  "spinbutton",
  "textbox",
  "combobox",
  "searchbox",
  "treeitem",
])

/** Whether a click on `node` is its own: a control, an editable place, or the primary itself. */
function hasOwnAction(node: PressNode): boolean {
  const tag = node.tagName.toLowerCase()
  if (OWN_TAGS.has(tag)) return true
  if (tag === "a" && node.getAttribute("href") !== null) return true
  const roles = node.getAttribute("role")?.toLowerCase().split(/\s+/) ?? []
  if (roles.some((role) => OWN_ROLES.has(role))) return true
  const editable = node.getAttribute("contenteditable")
  if (editable !== null && editable.toLowerCase() !== "false") return true
  // The primary is a control already; named as well, so that the click it is given is never
  // passed on again, whatever element it is.
  return node.getAttribute(PRIMARY) !== null || node.getAttribute(OWN_PRESS) !== null
}

/**
 * Whether `node` is in `row` with nothing of its own between them. False for what is not in the
 * row's elements at all: a menu, hover card or tooltip the row opened is drawn elsewhere in the
 * page, though its clicks still come to the row through React.
 */
function onTheRowItself(node: PressNode | null, row: PressNode): boolean {
  for (let at = node; at !== null; at = at.parentElement) {
    if (at === row) return true
    if (hasOwnAction(at)) return false
  }
  return false
}

/**
 * Whether a click on `row` is a press on the row itself, to be given to its primary: the main
 * button, once (not the second click of a double click), with no modifier key (they mean
 * something else: a new window, a range), not taken already (`preventDefault`), and both where it
 * began and where it landed on the row itself.
 */
export function goesToPrimary(press: RowPress, row: PressNode): boolean {
  if (press.button !== 0 || press.detail > 1) return false
  if (press.metaKey || press.ctrlKey || press.shiftKey || press.altKey) return false
  if (press.defaultPrevented) return false
  return onTheRowItself(press.target, row) && onTheRowItself(press.began, row)
}
