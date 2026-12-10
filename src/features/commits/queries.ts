import { keepPreviousData, useInfiniteQuery, useQuery } from "@tanstack/react-query"
import { createContext, useContext, useEffect, useMemo } from "react"

import { answerStaleTime, avatarBatcher, avatarKey } from "@/features/commits/avatars"
import {
  type CommitsPlan,
  PAGE,
  type PageParam,
  commitsOf,
  firstPageCount,
  nextPage,
} from "@/features/commits/model"
import * as dispatch from "@/features/machines/dispatch"
import { enabledWhen } from "@/features/machines/list"
import { type RepoRef, localRepo, repoKey } from "@/features/machines/where"
import { queryKeys } from "@/features/repos/query"
import type { CommitRange } from "@/lib/bindings/CommitRange"

/**
 * The commit queries. What says a list may have changed is a key the backend works out from
 * the tips the list depends on (the branch, the base, the push target's branches): it is
 * asked again whenever the repository's overview is read again (`stamp`: the overview's last
 * read, which the file watcher and focus bring), and the pages are keyed by its answer. A
 * branch moving reads them again; a file edited never does, and neither does coming back to
 * the tab while nothing moved (the pages never go stale by themselves).
 */

/** How many commits each part last showed, by repository (of a machine), branch and part. */
const shownDepth = new Map<string, number>()

export function useCommitListKey(repo: RepoRef, plan: CommitsPlan, stamp: number) {
  return useQuery({
    queryKey: queryKeys.commitListKey(repo, plan.branch, plan.base, stamp),
    queryFn: () => dispatch.commitListKey(repo, plan.repo, plan.branch, plan.base),
    // The last key stands while the next is asked: the pages stay as they are meanwhile.
    placeholderData: keepPreviousData,
    staleTime: Number.POSITIVE_INFINITY,
    refetchOnWindowFocus: false,
  })
}

/**
 * The pages of one part of the list (`range`), once `listKey` is known and `enabled`. Read
 * again under a new key, the first page asks for as many commits as were shown, so the
 * reader's place is still there; the old pages stay on screen until it answers.
 */
export function useCommitPages(
  repo: RepoRef,
  plan: CommitsPlan,
  range: CommitRange | null,
  listKey: string | undefined,
  enabled = true
) {
  const depth = `${repoKey(repo)}\u0000${plan.branch}\u0000${range?.kind ?? ""}`
  const query = useInfiniteQuery({
    queryKey: queryKeys.commitPages(
      repo,
      range?.kind ?? "none",
      plan.branch,
      plan.base,
      listKey ?? ""
    ),
    queryFn: ({ pageParam }) => {
      if (range === null) throw new Error("no commits to list")
      return dispatch.commitPage(repo, plan.repo, range, pageParam.skip, pageParam.count)
    },
    initialPageParam: {
      skip: 0,
      count: firstPageCount(shownDepth.get(depth) ?? 0),
    } satisfies PageParam,
    getNextPageParam: nextPage,
    enabled: enabledWhen(enabled && range !== null && listKey !== undefined),
    placeholderData: keepPreviousData,
    staleTime: Number.POSITIVE_INFINITY,
    refetchOnWindowFocus: false,
  })
  const commits = useMemo(() => commitsOf(query.data?.pages), [query.data])
  useEffect(() => {
    shownDepth.set(depth, commits.length)
  }, [depth, commits.length])
  return { query, commits, pushedTo: query.data?.pages[0]?.pushedTo ?? null }
}

/** One commit with its whole message, for its own view; marked against the branch. */
export function useCommitDetails(
  repo: RepoRef,
  plan: CommitsPlan,
  id: string | undefined,
  listKey: string | undefined
) {
  return useQuery({
    queryKey: queryKeys.commitDetails(repo, id ?? "", `${plan.branch}\u0000${listKey ?? ""}`),
    queryFn: () => dispatch.commitDetails(repo, plan.repo, id ?? "", plan.branch),
    enabled: enabledWhen(id !== undefined),
    placeholderData: (previous) =>
      previous?.summary.id.startsWith(id ?? "\u0000") ? previous : undefined,
    staleTime: Number.POSITIVE_INFINITY,
    refetchOnWindowFocus: false,
  })
}

/**
 * How many skeleton rows a part shows while its first page is read: as many as will come
 * when that is known (what is below then stays put), else a screenful's start.
 */
export function placeholderRows(expected: number | null): number {
  return expected === null ? 8 : Math.max(1, Math.min(expected, PAGE))
}

/**
 * The repository whose commits' faces are inside: their pictures are asked for in it. Without
 * one around, a face is drawn without asking.
 */
export const AvatarScope = createContext<RepoRef | null>(null)

/** Asks of one moment go together; through `backend` at the time of the call (self-tests wrap it). */
const avatars = avatarBatcher((repo, asks) => dispatch.commitAvatars(repo, asks))

/** The key of a face's picture outside any repository: never asked, as before machines. */
const NO_SCOPE = localRepo(-1)

/** How long a person's answer is kept once no face shows them. */
const AVATAR_KEPT_MS = 30 * 60_000

/**
 * The picture of the person with `email` (GitHub's, when the backend knows or can find out), in
 * the repository of the `AvatarScope` around; `commit` is a commit on screen that names them.
 * Asked once per address while one ask is out; never retried, never on focus: a face shown later
 * asks again only when the last answer was "could not ask" (`answerStaleTime`).
 */
export function useCommitAvatar(email: string, commit: string | undefined) {
  const repo = useContext(AvatarScope)
  const key = avatarKey(email)
  const query = useQuery({
    queryKey: queryKeys.commitAvatar(repo ?? NO_SCOPE, key ?? ""),
    queryFn: () => avatars.load(repo ?? NO_SCOPE, key ?? "", commit),
    enabled: enabledWhen(repo !== null && key !== null),
    staleTime: (asked) => answerStaleTime(asked.state.data),
    gcTime: AVATAR_KEPT_MS,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  })
  return { avatar: query.data, waiting: query.isFetching }
}
