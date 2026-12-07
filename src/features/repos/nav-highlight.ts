import { useCallback } from "react"

import { calm } from "@/features/appearance/preferences"

/**
 * The sidebar's selection: one raised shape under the chosen row that springs from row to
 * row, as Magpie's sidebar does (app.js, `navTopGo` / `navTopStep`). A spring in SwiftUI's
 * terms, response 0.42 s and damping 0.84, stepped four times a frame so that it moves the
 * same at any frame rate; a new target mid-flight keeps the speed it has. It sets off on the
 * press (before the click lands) and goes back if the press is cancelled. Put in place with
 * no motion on the first paint, when the shape first appears (with a 240 ms fade) and when
 * motion is reduced.
 */
const RESPONSE_S = 0.42
const DAMPING = 0.84
const STIFFNESS = ((2 * Math.PI) / RESPONSE_S) ** 2
const FRICTION = (4 * Math.PI * DAMPING) / RESPONSE_S
const SUBSTEPS = 4
const NAV_EASE = "cubic-bezier(0.32, 0.72, 0, 1)"
const APPEAR_MS = 240

/** The row of `box` that holds `element`: its child on the way up. */
function rowOf(box: HTMLElement, element: Element | null): HTMLElement | null {
  let node = element
  while (node !== null && node.parentElement !== box) node = node.parentElement
  return node instanceof HTMLElement && !node.hasAttribute("data-nav-hl") ? node : null
}

/**
 * Keeps the highlight (`[data-nav-hl]`, a child of the list) under the row whose link is the
 * current page (`data-status="active"`, which the router's links set). Returns the ref for the
 * list: a list drawn later (once the repositories are read) is taken up when it arrives.
 */
export function useNavHighlight(): (box: HTMLElement | null) => (() => void) | undefined {
  return useCallback((box: HTMLElement | null) => (box === null ? undefined : follow(box)), [])
}

/** Starts following the chosen row of `box`; returns what stops it. */
function follow(box: HTMLElement): (() => void) | undefined {
  const shape = box.querySelector<HTMLElement>(":scope > [data-nav-hl]")
  if (shape === null) return undefined
  const spring = { row: null as HTMLElement | null, y: 0, h: 0, vy: 0, vh: 0, at: 0, raf: 0 }
  let seen = false
  const draw = () => {
    shape.style.transform = `translateY(${spring.y}px)`
    shape.style.height = `${spring.h}px`
  }
  const put = (row: HTMLElement) => {
    Object.assign(spring, { y: row.offsetTop, h: row.offsetHeight, vy: 0, vh: 0 })
    draw()
  }
  const step = (now: number) => {
    const row = spring.row
    if (row === null || !row.isConnected) {
      spring.raf = 0
      return
    }
    const dt = Math.min(1 / 30, Math.max(0, (now - spring.at) / 1000))
    spring.at = now
    const toY = row.offsetTop
    const toH = row.offsetHeight
    const d = dt / SUBSTEPS
    for (let index = 0; index < SUBSTEPS; index += 1) {
      spring.vy += (STIFFNESS * (toY - spring.y) - FRICTION * spring.vy) * d
      spring.y += spring.vy * d
      spring.vh += (STIFFNESS * (toH - spring.h) - FRICTION * spring.vh) * d
      spring.h += spring.vh * d
    }
    const still =
      Math.abs(toY - spring.y) < 0.25 &&
      Math.abs(spring.vy) < 4 &&
      Math.abs(toH - spring.h) < 0.25 &&
      Math.abs(spring.vh) < 4
    if (still) {
      put(row)
      spring.raf = 0
      return
    }
    draw()
    spring.raf = requestAnimationFrame(step)
  }
  const go = (row: HTMLElement | null, wantGlide: boolean) => {
    // The same row at rest, or the very first placement: put there, not sent.
    const glide = wantGlide && seen && !(row === spring.row && spring.raf === 0)
    spring.row = row
    if (row === null) {
      cancelAnimationFrame(spring.raf)
      spring.raf = 0
      shape.hidden = true
      return
    }
    const appearing = shape.hidden
    shape.hidden = false
    if (!seen)
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          seen = !shape.hidden
        })
      )
    if (appearing || !glide || calm()) {
      cancelAnimationFrame(spring.raf)
      spring.raf = 0
      put(row)
      if (appearing && glide && !calm())
        shape.animate([{ opacity: 0 }, { opacity: 1 }], { duration: APPEAR_MS, easing: NAV_EASE })
      return
    }
    if (spring.raf === 0) {
      spring.at = performance.now()
      spring.raf = requestAnimationFrame(step)
    }
  }
  const current = () => rowOf(box, box.querySelector('a[data-status="active"]'))
  go(current(), false)
  const changes = new MutationObserver(() => {
    go(current(), true)
  })
  changes.observe(box, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ["data-status"],
  })
  // Off on the press, back if it does not become a click.
  const press = (event: PointerEvent) => {
    if (event.button !== 0 || !(event.target instanceof Element)) return
    const link = event.target.closest("a[href]")
    if (link === null || event.target.closest("[data-row-menu]") !== null) return
    go(rowOf(box, link), true)
  }
  const cancel = (event: PointerEvent) => {
    if (event.type === "pointercancel" || event.buttons !== 0) go(current(), true)
  }
  box.addEventListener("pointerdown", press)
  box.addEventListener("pointercancel", cancel)
  box.addEventListener("pointerleave", cancel)
  // Rows growing or going (a notice above, a repository added): back on its row at rest.
  const sizes = new ResizeObserver(() => {
    if (spring.raf === 0 && spring.row !== null && spring.row.isConnected) put(spring.row)
  })
  sizes.observe(box)
  return () => {
    cancelAnimationFrame(spring.raf)
    changes.disconnect()
    sizes.disconnect()
    box.removeEventListener("pointerdown", press)
    box.removeEventListener("pointercancel", cancel)
    box.removeEventListener("pointerleave", cancel)
  }
}

/** The highlight's classes: a raised card shape under the chosen row. */
export const NAV_HIGHLIGHT =
  "pointer-events-none absolute top-0 right-0 left-0 z-0 h-[30px] rounded-lg bg-card shadow-edge will-change-transform"
