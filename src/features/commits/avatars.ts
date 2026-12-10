/**
 * The pictures of commits' people: GitHub's, through the backend (`commit_avatars`), which asks
 * GitHub by commit and keeps what it says by address. The page asks by address: every face on
 * screen asks for its person (a query per address, so one person is asked for once however
 * many faces they have), and the asks of one moment go to the backend together, each with the
 * commit its face belongs to (`avatarBatcher`). Nothing here is drawn until it comes: a face
 * shows its own drawing meanwhile, and keeps it when there is no picture.
 */
import { type RepoRef, repoKey } from "@/features/machines/where"
import type { CommitAvatar } from "@/lib/bindings/CommitAvatar"
import type { CommitAvatarAnswer } from "@/lib/bindings/CommitAvatarAnswer"
import type { CommitAvatarAsk } from "@/lib/bindings/CommitAvatarAsk"

/** An address as a picture is asked for by: trimmed, lower case; null when there is none. */
export function avatarKey(email: string): string | null {
  const key = email.trim().toLowerCase()
  return key.includes("@") ? key : null
}

/** The address of the picture to draw, or null (the face draws its own). */
export function pictureOf(avatar: CommitAvatar | undefined): string | null {
  return avatar?.kind === "picture" ? avatar.url : null
}

/** The GitHub account a picture is of, or null. */
export function loginOf(avatar: CommitAvatar | undefined): string | null {
  return avatar?.kind === "picture" ? avatar.login : null
}

/**
 * How long an answer stands on the page. "Could not ask" not at all: whether it can be asked
 * depends on the commit a face offers and on gh, so a face shown later asks again (the backend
 * answers at once, from what it keeps, when nothing has changed). A picture, or GitHub's "no
 * account", for as long as the page is open (the backend decides when to ask GitHub again).
 */
export function answerStaleTime(avatar: CommitAvatar | undefined): number {
  return avatar === undefined || avatar.kind === "notAsked" ? 0 : Number.POSITIVE_INFINITY
}

/** How long the asks of one moment are gathered before they go: the faces of one screen. */
export const GATHER_MS = 30
/** The most addresses one call to the backend carries (the backend answers no more). */
export const MOST_PER_CALL = 200
/** The most commits sent for one address (the backend takes no more). */
export const MOST_COMMITS = 5

const NOT_ASKED: CommitAvatar = { kind: "notAsked" }

type Ask = (repo: RepoRef, asks: Array<CommitAvatarAsk>) => Promise<Array<CommitAvatarAnswer>>

type Waiting = { commits: Array<string>; settle: Array<(avatar: CommitAvatar) => void> }

/**
 * Gathers the asks of `wait` milliseconds and sends them in one call per repository (of a
 * machine: by `repoKey`, as two machines both have a repository 1) (at most
 * `MOST_PER_CALL` addresses each), the commits offered for one address together. A call that
 * fails answers "could not ask": a face never waits for ever and never shows an error.
 */
export function avatarBatcher(
  ask: Ask,
  wait = GATHER_MS,
  later: (run: () => void, ms: number) => unknown = setTimeout
) {
  let gathered = new Map<string, { repo: RepoRef; people: Map<string, Waiting> }>()
  let scheduled = false

  const send = (repo: RepoRef, part: Array<[string, Waiting]>) => {
    const settle = (answers: ReadonlyMap<string, CommitAvatar>) => {
      for (const [key, waiting] of part)
        for (const done of waiting.settle) done(answers.get(key) ?? NOT_ASKED)
    }
    let call: Promise<Array<CommitAvatarAnswer>>
    try {
      call = ask(
        repo,
        part.map(([email, waiting]) => ({ email, commits: waiting.commits }))
      )
    } catch {
      settle(new Map())
      return
    }
    call.then(
      (answers) => {
        settle(
          new Map(answers.map((answer) => [avatarKey(answer.email) ?? answer.email, answer.avatar]))
        )
      },
      () => {
        settle(new Map())
      }
    )
  }

  const flush = () => {
    scheduled = false
    const now = gathered
    gathered = new Map()
    for (const { repo, people } of now.values()) {
      const all = [...people]
      for (let at = 0; at < all.length; at += MOST_PER_CALL)
        send(repo, all.slice(at, at + MOST_PER_CALL))
    }
  }

  return {
    /**
     * The answer for `email` (an `avatarKey`) in a repository; `commit`, when given, is one
     * that names them, on screen.
     */
    load(repo: RepoRef, email: string, commit?: string): Promise<CommitAvatar> {
      return new Promise((resolve) => {
        const name = repoKey(repo)
        let people = gathered.get(name)?.people
        if (people === undefined) {
          people = new Map()
          gathered.set(name, { repo, people })
        }
        let waiting = people.get(email)
        if (waiting === undefined) {
          waiting = { commits: [], settle: [] }
          people.set(email, waiting)
        }
        if (
          commit !== undefined &&
          !waiting.commits.includes(commit) &&
          waiting.commits.length < MOST_COMMITS
        )
          waiting.commits.push(commit)
        waiting.settle.push(resolve)
        if (!scheduled) {
          scheduled = true
          later(flush, wait)
        }
      })
    },
  }
}
