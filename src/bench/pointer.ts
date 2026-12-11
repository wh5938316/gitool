/**
 * What a pointer and a keyboard would send, dispatched from the page itself. Nothing here
 * moves the real pointer or types for real (no OS-level injection, by design), so CSS
 * `:hover` never applies, and neither does keyboard focus (a self-test window is not the
 * key window, so nothing in it matches `:focus`). What is revealed on hover is also revealed
 * while its menu is open, and that is what the checks can use.
 */

const middleOf = (element: Element) => {
  const rect = element.getBoundingClientRect()
  return { clientX: rect.x + rect.width / 2, clientY: rect.y + rect.height / 2 }
}

/** Moves the mouse onto `element`, as far as the page can tell. */
export function hover(element: HTMLElement) {
  const options = {
    bubbles: true,
    cancelable: true,
    pointerType: "mouse",
    ...middleOf(element),
  } as const
  element.dispatchEvent(new PointerEvent("pointerover", options))
  element.dispatchEvent(new PointerEvent("pointerenter", { ...options, bubbles: false }))
  element.dispatchEvent(new MouseEvent("mouseover", options))
  element.dispatchEvent(new MouseEvent("mouseenter", { ...options, bubbles: false }))
  element.dispatchEvent(new PointerEvent("pointermove", options))
  element.dispatchEvent(new MouseEvent("mousemove", options))
}

/** Moves the mouse off `element` again. */
export function leave(element: HTMLElement) {
  const options = { bubbles: true, cancelable: true, pointerType: "mouse" } as const
  element.dispatchEvent(new PointerEvent("pointerout", options))
  element.dispatchEvent(new PointerEvent("pointerleave", { ...options, bubbles: false }))
  element.dispatchEvent(new MouseEvent("mouseout", options))
  element.dispatchEvent(new MouseEvent("mouseleave", { ...options, bubbles: false }))
}

const mainButton = (element: Element) => {
  const at = { bubbles: true, cancelable: true, composed: true, button: 0, ...middleOf(element) }
  return { at, pointer: { ...at, pointerId: 1, pointerType: "mouse", isPrimary: true } }
}

/** The main mouse button goes down on `element` and stays down: the first half of `press`. */
export function pressDown(element: Element) {
  const { at, pointer } = mainButton(element)
  element.dispatchEvent(new PointerEvent("pointerdown", { ...pointer, buttons: 1 }))
  element.dispatchEvent(new MouseEvent("mousedown", { ...at, buttons: 1 }))
}

/** The main mouse button comes up over `element`, which makes a click: the second half. */
export function release(element: Element) {
  const { at, pointer } = mainButton(element)
  element.dispatchEvent(new PointerEvent("pointerup", pointer))
  element.dispatchEvent(new MouseEvent("mouseup", at))
  element.dispatchEvent(new MouseEvent("click", { ...at, detail: 1 }))
}

/**
 * Presses `element` with the main mouse button: the events a real click sends, in order. An
 * icon's drawing (SVG) too, where a press on the icon lands.
 */
export function press(element: HTMLElement | SVGElement) {
  pressDown(element)
  element.focus()
  release(element)
}

/** A right-click on `element` (what opens a context menu). */
export function rightClick(element: HTMLElement) {
  const at = { bubbles: true, cancelable: true, composed: true, button: 2, ...middleOf(element) }
  const pointer = { ...at, pointerId: 1, pointerType: "mouse", isPrimary: true }
  element.dispatchEvent(new PointerEvent("pointerdown", { ...pointer, buttons: 2 }))
  element.dispatchEvent(new MouseEvent("mousedown", { ...at, buttons: 2 }))
  element.dispatchEvent(new MouseEvent("contextmenu", { ...at, buttons: 2 }))
  element.dispatchEvent(new PointerEvent("pointerup", pointer))
  element.dispatchEvent(new MouseEvent("mouseup", at))
}

/** A key pressed where the focus is (Escape closes the open popup, say). */
export function key(name: string, target: Element = document.activeElement ?? document.body) {
  const options = { key: name, bubbles: true, cancelable: true, composed: true }
  target.dispatchEvent(new KeyboardEvent("keydown", options))
  target.dispatchEvent(new KeyboardEvent("keyup", options))
}
