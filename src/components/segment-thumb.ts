import { type RefObject, useLayoutEffect } from "react"

import { calm } from "@/features/appearance/preferences"

/**
 * The raised thumb of a segmented control, sliding to the chosen option (Magpie's `slide`,
 * app.js): placed with a translateX and a width; a change of choice glides it there from
 * where it is drawn now, 280 ms on Magpie's ease. The first placement, a resize and a
 * choice made while motion is reduced put it there at once. (Magpie's thumb glides even
 * with Reduce motion on: its glide is `Element.animate`, which the stylesheet's rule cannot
 * reach. Here it asks `calm()`.)
 */
const THUMB_MS = 280
const THUMB_EASE = "cubic-bezier(0.2, 0.8, 0.2, 1)"

type Place = { x: number; w: number }

const styleOf = (place: Place) => ({
  transform: `translateX(${place.x}px)`,
  width: `${place.w}px`,
})

/** Where the thumb is drawn now, mid-glide included; undefined before its first placement. */
function drawnAt(thumb: HTMLElement): Place | undefined {
  if (thumb.style.width === "") return undefined
  const style = getComputedStyle(thumb)
  const matrix = new DOMMatrixReadOnly(style.transform === "none" ? undefined : style.transform)
  return { x: matrix.m41, w: Number.parseFloat(style.width) }
}

/**
 * Keeps the thumb (`[data-seg-thumb]`, the list's first child) under the option that matches
 * `selected` (an attribute selector: `[data-active]` for tabs, `[data-checked]` for radios).
 */
export function useSegmentThumb(list: RefObject<HTMLElement | null>, selected: string) {
  useLayoutEffect(() => {
    const box = list.current
    const thumb = box?.querySelector<HTMLElement>(":scope > [data-seg-thumb]")
    if (box === null || thumb === null || thumb === undefined) return undefined
    const place = (glide: boolean) => {
      const option = box.querySelector<HTMLElement>(`:scope > ${selected}`)
      if (option === null) {
        thumb.style.opacity = "0"
        return
      }
      // Offsets, not the screen: a list inside a page that is still sliding in measures the
      // same.
      const to = { x: option.offsetLeft, w: option.offsetWidth }
      const from = drawnAt(thumb)
      for (const animation of thumb.getAnimations()) animation.cancel()
      Object.assign(thumb.style, styleOf(to), { opacity: "" })
      if (!glide || from === undefined || calm() || (from.x === to.x && from.w === to.w)) return
      thumb.animate([styleOf(from), styleOf(to)], { duration: THUMB_MS, easing: THUMB_EASE })
    }
    place(false)
    const choices = new MutationObserver(() => {
      place(true)
    })
    choices.observe(box, {
      subtree: true,
      attributes: true,
      attributeFilter: [selected.slice(1, -1)],
    })
    // A size changing (the chosen option's words turning bold, a count going up): put
    // there, or, mid-glide, glide on to where it now lands.
    const sizes = new ResizeObserver(() => {
      place(thumb.getAnimations().some((animation) => animation.playState === "running"))
    })
    sizes.observe(box)
    for (const child of box.children) sizes.observe(child)
    return () => {
      choices.disconnect()
      sizes.disconnect()
    }
  }, [list, selected])
}

/** The thumb's classes: under the options, the chosen one's raised surface. */
export const THUMB =
  "pointer-events-none absolute top-0.5 bottom-0.5 left-0 rounded-md bg-[var(--mp-seg-thumb)] shadow-edge"
