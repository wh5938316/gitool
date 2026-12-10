import { useRouterState } from "@tanstack/react-router"

/** The pages of no machine: the sidebar keeps listing the machine it listed before them. */
const NEUTRAL = new Set(["/settings"])

/** The machine the sidebar listed last (`null`: this Mac), for this run only. */
let last: string | null = null

/**
 * The machine whose repositories the sidebar lists (`null`: this Mac): the one the page is of
 * (`/machines/<id>/…`, or this Mac's own pages), or on a page of no machine (Settings), the
 * one before it. This Mac when the app starts.
 */
export function chosenFor(pathname: string): string | null {
  const machine = /^\/machines\/([^/]+)/.exec(pathname)
  if (machine !== null) last = decodeURIComponent(machine[1] ?? "")
  else if (!NEUTRAL.has(pathname)) last = null
  return last
}

/** `chosenFor` the page shown now. */
export function useChosenMachine(): string | null {
  const pathname = useRouterState({ select: (state) => state.location.pathname })
  return chosenFor(pathname)
}
