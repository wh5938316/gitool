import { useSyncExternalStore } from "react"

function subscribe(listener: () => void): () => void {
  const observer = new MutationObserver(listener)
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] })
  return () => {
    observer.disconnect()
  }
}

const current = () => (document.documentElement.classList.contains("dark") ? "dark" : "light")

/**
 * The theme the app is showing, light or dark, as ThemeProvider applied it to the
 * document (it resolves "system" itself). For a DiffView's `colorScheme`: the diff
 * renders in its own shadow DOM and does not see the document's `dark` class.
 */
export function useDocumentColorScheme(): "light" | "dark" {
  return useSyncExternalStore(subscribe, current)
}
