import { describe, expect, it } from "vitest"

import {
  MOST_COMMITS,
  MOST_PER_CALL,
  answerStaleTime,
  avatarBatcher,
  avatarKey,
  loginOf,
  pictureOf,
} from "@/features/commits/avatars"
import { localRepo, machineRepo, repoKey, thereFrom } from "@/features/machines/where"
import type { CommitAvatar } from "@/lib/bindings/CommitAvatar"
import type { CommitAvatarAnswer } from "@/lib/bindings/CommitAvatarAnswer"
import type { CommitAvatarAsk } from "@/lib/bindings/CommitAvatarAsk"

const ONE = localRepo(1)
const TWO = localRepo(2)
const OTHER = machineRepo(thereFrom("m1", "h1"), 1)

const PICTURE_URL = "https://avatars.githubusercontent.com/u/1001?s=64&v=4"
const picture: CommitAvatar = { kind: "picture", login: "ada-l", url: PICTURE_URL }

/** A batcher whose gathering ends when `flush` is called, and whose calls are recorded. */
function harness(answer: (asks: Array<CommitAvatarAsk>) => Promise<Array<CommitAvatarAnswer>>) {
  const calls: Array<{ repo: string; asks: Array<CommitAvatarAsk> }> = []
  let pending: Array<() => void> = []
  const batcher = avatarBatcher(
    (repo, asks) => {
      calls.push({ repo: repoKey(repo), asks })
      return answer(asks)
    },
    30,
    (run) => {
      pending.push(run)
    }
  )
  const flush = () => {
    const now = pending
    pending = []
    for (const run of now) run()
  }
  return { batcher, calls, flush, scheduled: () => pending.length }
}

describe("a person's picture", () => {
  it("is asked for by the address in lower case, never without one", () => {
    expect(avatarKey(" Ada@Example.Invalid ")).toBe("ada@example.invalid")
    expect(avatarKey("")).toBeNull()
    expect(avatarKey("Ada Lovelace")).toBeNull()
  })

  it("is drawn only from a picture answer", () => {
    expect(pictureOf(picture)).toBe(PICTURE_URL)
    expect(loginOf(picture)).toBe("ada-l")
    for (const avatar of [{ kind: "unknown" }, { kind: "notAsked" }, undefined] as const) {
      expect(pictureOf(avatar)).toBeNull()
      expect(loginOf(avatar)).toBeNull()
    }
  })

  it("is asked again when it could not be asked, and not when GitHub answered", () => {
    expect(answerStaleTime({ kind: "notAsked" })).toBe(0)
    expect(answerStaleTime(undefined)).toBe(0)
    expect(answerStaleTime({ kind: "unknown" })).toBe(Number.POSITIVE_INFINITY)
    expect(answerStaleTime(picture)).toBe(Number.POSITIVE_INFINITY)
  })
})

describe("the asks of one moment", () => {
  it("go together, one call per repository, each address once with its commits", async () => {
    const { batcher, calls, flush, scheduled } = harness(async (asks) =>
      asks.map((ask) => ({
        // The backend gives the address back as it was asked.
        email: ask.email,
        avatar: ask.email === "ada@example.invalid" ? picture : ({ kind: "unknown" } as const),
      }))
    )
    const ada = batcher.load(ONE, "ada@example.invalid", "a1")
    const adaAgain = batcher.load(ONE, "ada@example.invalid", "a2")
    const grace = batcher.load(ONE, "grace@example.invalid")
    const elsewhere = batcher.load(TWO, "ada@example.invalid", "b1")
    // Repository 1 of another machine is another repository.
    const there = batcher.load(OTHER, "ada@example.invalid", "c1")
    expect(scheduled()).toBe(1)
    expect(calls).toEqual([])
    flush()
    expect(calls).toEqual([
      {
        repo: "1",
        asks: [
          { email: "ada@example.invalid", commits: ["a1", "a2"] },
          { email: "grace@example.invalid", commits: [] },
        ],
      },
      { repo: "2", asks: [{ email: "ada@example.invalid", commits: ["b1"] }] },
      { repo: "m:m1:h1:1", asks: [{ email: "ada@example.invalid", commits: ["c1"] }] },
    ])
    expect(await ada).toEqual(picture)
    expect(await adaAgain).toEqual(picture)
    expect(await grace).toEqual({ kind: "unknown" })
    expect(await elsewhere).toEqual(picture)
    expect(await there).toEqual(picture)
    // The next ask starts a new gathering.
    void batcher.load(ONE, "edsger@example.invalid")
    expect(scheduled()).toBe(1)
  })

  it("carry a few commits per address and a bounded number of addresses per call", () => {
    const { batcher, calls, flush } = harness(async () => [])
    for (let n = 0; n < MOST_COMMITS + 3; n += 1)
      void batcher.load(ONE, "ada@example.invalid", `c${n}`)
    for (let n = 0; n < MOST_PER_CALL + 10; n += 1) void batcher.load(ONE, `p${n}@example.invalid`)
    flush()
    expect(calls.map((call) => call.asks.length)).toEqual([MOST_PER_CALL, 11])
    expect(calls[0]?.asks[0]?.commits).toHaveLength(MOST_COMMITS)
  })

  it("answer 'could not ask' when the call fails or leaves someone out, never an error", async () => {
    const failing = harness(async () => {
      throw new Error("the repository is archived")
    })
    const lost = failing.batcher.load(ONE, "ada@example.invalid")
    failing.flush()
    expect(await lost).toEqual({ kind: "notAsked" })

    const throwing = avatarBatcher(
      () => {
        throw new Error("no backend")
      },
      0,
      (run) => {
        run()
      }
    )
    expect(await throwing.load(ONE, "ada@example.invalid")).toEqual({ kind: "notAsked" })

    const partial = harness(async () => [{ email: "Grace@Example.Invalid", avatar: picture }])
    const ada = partial.batcher.load(ONE, "ada@example.invalid")
    const grace = partial.batcher.load(ONE, "grace@example.invalid")
    partial.flush()
    expect(await ada).toEqual({ kind: "notAsked" })
    expect(await grace).toEqual(picture)
  })
})
