import { createCn } from "cn/config"

/** The font sizes `src/index.css` adds to Tailwind's theme (`--text-cap` and the rest). */
export const FONT_SIZES = ["menu", "cap", "label", "tiny", "stat"] as const

/**
 * Joins class names and settles their conflicts, as the `cn` package's own `cn` does, knowing
 * the app's font sizes. Without them it takes `text-cap` for a text colour: beside a colour one
 * of the two is dropped, and a later size does not replace it. The lint config refuses `cn`
 * from "cn", so that every merge in the app is this one.
 */
export const cn = createCn({
  extend: { classGroups: { "font-size": [{ text: [...FONT_SIZES] }] } },
})
