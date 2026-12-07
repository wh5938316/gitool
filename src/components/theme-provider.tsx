import * as React from "react"

import { usePreferences } from "@/features/appearance/preferences"

const COLOR_SCHEME_QUERY = "(prefers-color-scheme: dark)"

/** How long the colours take to cross over when the theme changes (Magpie: .25s, kept 450 ms). */
const CROSSFADE_MS = 450

/** Lets every colour cross over to the new theme instead of snapping (see index.css). */
let crossfadeTimer: ReturnType<typeof setTimeout> | undefined
function crossfade(root: HTMLElement) {
  root.classList.add("mp-theming")
  clearTimeout(crossfadeTimer)
  crossfadeTimer = setTimeout(() => {
    root.classList.remove("mp-theming")
  }, CROSSFADE_MS)
}

function applyScheme(scheme: "light" | "dark") {
  const root = document.documentElement
  if (root.classList.contains(scheme)) return
  // Not on the first paint: only a change crossfades.
  if (root.classList.contains("light") || root.classList.contains("dark")) crossfade(root)
  root.classList.remove("light", "dark")
  root.classList.add(scheme)
}

/**
 * Applies the appearance preferences to the document: the colour scheme as the `light` or
 * `dark` class (following the system while it is "system"), and less motion as
 * `data-motion="reduce"`. The attribute is only written when the preference changes, so a
 * self-test that sets it itself keeps it.
 */
export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const { colorScheme, motion } = usePreferences()

  React.useEffect(() => {
    const query = window.matchMedia(COLOR_SCHEME_QUERY)
    const apply = () => {
      applyScheme(colorScheme === "system" ? (query.matches ? "dark" : "light") : colorScheme)
    }
    apply()
    if (colorScheme !== "system") return undefined
    query.addEventListener("change", apply)
    return () => {
      query.removeEventListener("change", apply)
    }
  }, [colorScheme])

  const appliedMotion = React.useRef<string | undefined>(undefined)
  React.useEffect(() => {
    const root = document.documentElement
    if (motion === "reduce") root.dataset["motion"] = "reduce"
    else if (appliedMotion.current === "reduce") delete root.dataset["motion"]
    appliedMotion.current = motion
  }, [motion])

  return children
}
