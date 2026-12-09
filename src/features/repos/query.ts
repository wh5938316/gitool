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
  /**
   * The pull requests last read from GitHub (in the backend's memory; reading them again is
   * up to `features/operations/queries.ts`, never a refetch on focus).
   */
  pullRequests: (id: number) => ["repository", id, "pull-requests"] as const,
  /** When the remotes were last fetched. */
  lastFetched: (id: number) => ["repository", id, "last-fetched"] as const,
  /** What the actions of a branch's menu would do, asked when the menu opens. */
  menuPreviews: (id: number, branch: string) =>
    ["repository", id, "menu-previews", branch] as const,
  locationStatus: (path: string) => ["location", path, "status"] as const,
  /**
   * A checkout's uncommitted changes and what of them is staged (features/staging): under the
   * location, so what refreshes a checkout (a change on disk, an operation) reads it again.
   */
  uncommitted: (path: string) => ["location", path, "uncommitted"] as const,
  /**
   * A branch's commits (features/commits/queries.ts): the key that says when a list may have
   * changed, asked again with every overview read (`stamp`), and the pages, under that key, so
   * a branch, base or push target moving reads them again and an edited file does not.
   */
  commits: (id: number) => ["repository", id, "commits"] as const,
  commitListKey: (id: number, branch: string, base: string | null, stamp: number) =>
    ["repository", id, "commits", "key", branch, base ?? "", stamp] as const,
  commitPages: (id: number, range: string, branch: string, base: string | null, key: string) =>
    ["repository", id, "commits", "pages", range, branch, base ?? "", key] as const,
  commitDetails: (id: number, commit: string, branch: string) =>
    ["repository", id, "commits", "details", commit, branch] as const,
  /**
   * A person's picture, by their address in lower case (features/commits/avatars.ts): beside
   * the commits, not under them, so that reading a list again never asks for pictures again.
   */
  commitAvatar: (id: number, email: string) => ["repository", id, "avatars", email] as const,
  /**
   * A repository's sessions, counts only or listed, for its current branches and checkouts
   * (`shape`, see features/sessions/model.ts): under the repository, so archiving it drops
   * them and a new environment reads them again.
   */
  sessions: (id: number) => ["repository", id, "sessions"] as const,
  sessionCounts: (id: number, shape: string) =>
    ["repository", id, "sessions", "counts", shape] as const,
  sessionList: (id: number, shape: string) =>
    ["repository", id, "sessions", "list", shape] as const,
  /** The folders scanned for session records. */
  sessionRoots: ["session-roots"] as const,
  /** The terminal terminal sessions resume in, and which terminals are installed. */
  terminals: ["terminals"] as const,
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
  // TanStack Query refetches on `visibilitychange`, which a desktop window that loses focus
  // to another app never fires; `focus` is what says the person is back, and only it
  // refetches. Visibility is left out on purpose: a window shown or uncovered without
  // anyone at it (the first showing of a window whose page loaded first, a display waking)
  // would refetch everything on screen with nobody there, and the file watcher keeps what
  // is shown in step anyway. Until the first focus or blur, "focused" follows whether the
  // page is visible without telling anyone, so polling (`refetchInterval`) still pauses
  // while the window is hidden.
  focusManager.setEventListener((setFocused) => {
    const onFocus = () => {
      setFocused(true)
    }
    const onBlur = () => {
      setFocused(false)
    }
    window.addEventListener("focus", onFocus)
    window.addEventListener("blur", onBlur)
    return () => {
      window.removeEventListener("focus", onFocus)
      window.removeEventListener("blur", onBlur)
    }
  })
  return new QueryClient({
    defaultOptions: {
      // Every query is a call into the app's own backend: the network has nothing to do
      // with it. With the default mode an `offline` event (Wi-Fi gone) would pause every
      // query, and the `online` that follows would refetch everything on screen.
      queries: {
        staleTime: 0,
        retry: false,
        refetchOnWindowFocus: true,
        networkMode: "always",
        refetchOnReconnect: false,
      },
      mutations: { retry: false, networkMode: "always" },
    },
  })
}
