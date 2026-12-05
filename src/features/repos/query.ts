import { QueryClient, focusManager } from "@tanstack/react-query"

/**
 * Keys for everything read from the backend. Git state (overview, location status) and
 * stored notes are separate queries, so saving a note never re-runs git.
 */
export const queryKeys = {
  /** Both lists: invalidating this prefix refreshes the archive too. */
  repositories: ["repositories"] as const,
  archived: ["repositories", "archived"] as const,
  repository: (id: number) => ["repository", id] as const,
  overview: (id: number) => ["repository", id, "overview"] as const,
  notes: (id: number) => ["repository", id, "notes"] as const,
  locationStatus: (path: string) => ["location", path, "status"] as const,
  /** Where PATH came from, and which git and gh are used. */
  tools: ["tools"] as const,
  watchStatus: ["watch-status"] as const,
}

/**
 * The page's query client. Git state is read live, so nothing is considered fresh: a
 * query refetches whenever a view mounts it and whenever the window regains focus.
 * Commands fail the same way on a retry (a path that is not a repository stays one),
 * so there are no retries.
 */
export function createQueryClient(): QueryClient {
  // TanStack Query only listens for `visibilitychange`, which a desktop window that
  // loses focus to another app never fires; `focus` is what says the person is back.
  focusManager.setEventListener((setFocused) => {
    const onFocus = () => {
      setFocused(true)
    }
    const onBlur = () => {
      setFocused(false)
    }
    const onVisibility = () => {
      setFocused(document.visibilityState === "visible" ? undefined : false)
    }
    window.addEventListener("focus", onFocus)
    window.addEventListener("blur", onBlur)
    document.addEventListener("visibilitychange", onVisibility)
    return () => {
      window.removeEventListener("focus", onFocus)
      window.removeEventListener("blur", onBlur)
      document.removeEventListener("visibilitychange", onVisibility)
    }
  })
  return new QueryClient({
    defaultOptions: {
      queries: { staleTime: 0, retry: false, refetchOnWindowFocus: true },
      mutations: { retry: false },
    },
  })
}
