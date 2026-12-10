import { QueryClient, focusManager } from "@tanstack/react-query"

import { reachable } from "@/features/machines/list"
import type { CheckoutRef, LocalRepo, RepoRef, There, Where } from "@/features/machines/where"

/** A key of this Mac as it is; of another machine, the same behind the machine and helper. */
const on = (where: Where, key: ReadonlyArray<unknown>): ReadonlyArray<unknown> =>
  where.kind === "here" ? key : ["machine", where.machine, where.helper, ...key]

/**
 * Keys for everything read from the backend. Git state (overview, location status) and
 * stored notes are separate queries, so saving a note never re-runs git.
 *
 * Every key of something a machine has takes that machine (`Where`, or a repository or
 * checkout that says it): this Mac's keys are as they always were, another machine's are the
 * same behind `["machine", id, helper]`, so that nothing of one machine is ever taken for
 * another's (both have a repository 1, and maybe the same paths).
 */
export const queryKeys = {
  /** Both lists: invalidating this prefix refreshes the archive too. */
  repositories: (where: Where) => on(where, ["repositories"]),
  archived: (where: Where) => on(where, ["repositories", "archived"]),
  /** Every repository's queries on a machine: a prefix. */
  anyRepository: (where: Where) => on(where, ["repository"]),
  repository: (repo: RepoRef) => on(repo.where, ["repository", repo.id]),
  overview: (repo: RepoRef) => on(repo.where, ["repository", repo.id, "overview"]),
  notes: (repo: RepoRef) => on(repo.where, ["repository", repo.id, "notes"]),
  /**
   * The pull requests last read from GitHub (in the backend's memory; reading them again is
   * up to `features/operations/queries.ts`, never a refetch on focus).
   */
  pullRequests: (repo: RepoRef) => on(repo.where, ["repository", repo.id, "pull-requests"]),
  /** When the remotes were last fetched. */
  lastFetched: (repo: RepoRef) => on(repo.where, ["repository", repo.id, "last-fetched"]),
  /** What the actions of a branch's menu would do, asked when the menu opens. */
  menuPreviews: (repo: LocalRepo, branch: string) =>
    on(repo.where, ["repository", repo.id, "menu-previews", branch]),
  /** Every checkout's queries on a machine: a prefix. */
  anyLocation: (where: Where) => on(where, ["location"]),
  locationStatus: (checkout: CheckoutRef) =>
    on(checkout.repo.where, ["location", checkout.path, "status"]),
  /**
   * A checkout's uncommitted changes and what of them is staged (features/staging): under the
   * location, so what refreshes a checkout (a change on disk, an operation) reads it again.
   */
  uncommitted: (checkout: CheckoutRef) =>
    on(checkout.repo.where, ["location", checkout.path, "uncommitted"]),
  /**
   * A branch's commits (features/commits/queries.ts): the key that says when a list may have
   * changed, asked again with every overview read (`stamp`), and the pages, under that key, so
   * a branch, base or push target moving reads them again and an edited file does not.
   */
  commits: (repo: RepoRef) => on(repo.where, ["repository", repo.id, "commits"]),
  commitListKey: (repo: RepoRef, branch: string, base: string | null, stamp: number) =>
    on(repo.where, ["repository", repo.id, "commits", "key", branch, base ?? "", stamp]),
  commitPages: (repo: RepoRef, range: string, branch: string, base: string | null, key: string) =>
    on(repo.where, ["repository", repo.id, "commits", "pages", range, branch, base ?? "", key]),
  commitDetails: (repo: RepoRef, commit: string, branch: string) =>
    on(repo.where, ["repository", repo.id, "commits", "details", commit, branch]),
  /**
   * A person's picture, by their address in lower case (features/commits/avatars.ts): beside
   * the commits, not under them, so that reading a list again never asks for pictures again.
   */
  commitAvatar: (repo: RepoRef, email: string) =>
    on(repo.where, ["repository", repo.id, "avatars", email]),
  /**
   * A repository's sessions, counts only or listed, for its current branches and checkouts
   * (`shape`, see features/sessions/model.ts): under the repository, so archiving it drops
   * them and a new environment reads them again.
   */
  sessions: (repo: RepoRef) => on(repo.where, ["repository", repo.id, "sessions"]),
  sessionCounts: (repo: RepoRef, shape: string) =>
    on(repo.where, ["repository", repo.id, "sessions", "counts", shape]),
  sessionList: (repo: RepoRef, shape: string) =>
    on(repo.where, ["repository", repo.id, "sessions", "list", shape]),
  /** The folders scanned for session records. */
  sessionRoots: (where: Where) => on(where, ["session-roots"]),
  /** The terminal terminal sessions resume in, and which terminals are installed: this Mac's. */
  terminals: ["terminals"] as const,
  /** Where PATH came from, and which git and gh are used. */
  tools: (where: Where) => on(where, ["tools"]),
  watchStatus: (where: Where) => on(where, ["watch-status"]),
  /**
   * The folders in a folder of another machine (null: its helper's home folder), while a
   * repository's folder is chosen there (features/machines/AddOnMachineDialog.tsx).
   */
  folders: (there: There, path: string | null) => on(there, ["folders", path ?? ""]),
  /** Everything read from one helper of another machine: a prefix. */
  machine: (there: There) => ["machine", there.machine, there.helper] as const,
}

/**
 * Whether `key` was read from the machine `machine` through a helper other than `helper`:
 * what is dropped once the machine is reached through `helper`.
 */
export const ofAnotherHelper = (key: ReadonlyArray<unknown>, machine: string, helper: string) =>
  key[0] === "machine" && key[1] === machine && key[2] !== helper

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
        // Another machine's queries wait while it is not connected: what was read from it
        // stays on screen, and nothing is asked of a machine that cannot answer. A query that
        // sets its own `enabled` adds this to it (`enabledWhen`).
        enabled: (query) => reachable(query.queryKey),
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
