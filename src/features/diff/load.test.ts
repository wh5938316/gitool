import { describe, expect, it } from "vitest"

import { type LoadHandlers, startLoad, truncatedSizes } from "@/features/diff/load"
import type { PatchFile } from "@/features/diff/patch"
import type { DiffLoader } from "@/features/diff/source"
import type { ChangedFile } from "@/lib/bindings/ChangedFile"
import type { PatchStreamSummary } from "@/lib/bindings/PatchStreamSummary"

const encoder = new TextEncoder()
const batchOf = (...paths: Array<string>) =>
  encoder.encode(
    paths
      .map(
        (path) =>
          `diff --git a/${path} b/${path}\nindex 1111111..2222222 100644\n--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n-a\n+b\n`
      )
      .join("")
  ).buffer

const summaryOf = (batches: number): PatchStreamSummary => ({
  files: batches,
  truncatedFiles: 0,
  truncated: [],
  bytes: 0,
  batches,
  gitMs: 1,
  complete: true,
  fingerprint: null,
})

const noop = () => {}

type Deferred<T> = {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (error: unknown) => void
}
function deferred<T>(): Deferred<T> {
  let resolve: (value: T) => void = noop
  let reject: (error: unknown) => void = noop
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

/** A loader whose answers the test hands out one by one, in any order. */
function fakeLoader() {
  const list = deferred<Array<ChangedFile>>()
  const stream = deferred<PatchStreamSummary>()
  let send: ((bytes: ArrayBuffer) => void) | undefined
  let requestedLimit: number | undefined
  const loader: DiffLoader = {
    listFiles: () => list.promise,
    streamPatch: (onBatch, maxFileBytes) => {
      send = onBatch
      requestedLimit = maxFileBytes
      return stream.promise
    },
    filePatch: () => Promise.reject(new Error("not used")),
    fingerprint: () => Promise.resolve("unused"),
  }
  return {
    loader,
    list,
    stream,
    send: (bytes: ArrayBuffer) => send?.(bytes),
    limit: () => requestedLimit,
  }
}

/** Handlers that record what they were told, in order. */
function recorder() {
  const events: Array<string> = []
  const handlers: LoadHandlers = {
    listed: (files) => events.push(`listed ${files.length}`),
    batch: (files: Array<PatchFile>) => events.push(`batch ${files.map((f) => f.id).join(",")}`),
    finished: (summary) => events.push(`finished ${summary.batches}`),
    failed: (message) => events.push(`failed ${message}`),
  }
  return { events, handlers }
}

const listed = (...paths: Array<string>): Array<ChangedFile> =>
  paths.map((path) => ({ path, previousPath: null, status: "modified" }))

describe("startLoad", () => {
  it("requests list and stream together and finishes only after the last batch", async () => {
    const fake = fakeLoader()
    const { events, handlers } = recorder()
    const load = startLoad(fake.loader, 1000, handlers)
    expect(fake.limit()).toBe(1000)

    fake.send(batchOf("a.ts"))
    fake.list.resolve(listed("a.ts", "b.ts", "c.ts"))
    // The summary overtakes the last batch, as it can over Tauri's channel.
    fake.stream.resolve(summaryOf(2))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(events).toEqual(["batch diff:a.ts", "listed 3"])

    fake.send(batchOf("b.ts", "c.ts"))
    await load.done
    expect(events).toEqual([
      "batch diff:a.ts",
      "listed 3",
      "batch diff:b.ts,diff:c.ts",
      "finished 2",
    ])
    expect(load.timings.batches).toBe(2)
    expect(load.timings.streamedMs).toBeGreaterThanOrEqual(0)
  })

  it("drops batches that arrive after it was cancelled", async () => {
    const fake = fakeLoader()
    const { events, handlers } = recorder()
    const load = startLoad(fake.loader, undefined, handlers)
    fake.list.resolve(listed("a.ts", "b.ts"))
    fake.send(batchOf("a.ts"))
    await new Promise((resolve) => setTimeout(resolve, 0))

    load.cancel()
    fake.send(batchOf("b.ts"))
    fake.stream.resolve(summaryOf(2))
    await load.done
    expect(events).toEqual(["batch diff:a.ts", "listed 2"])
    expect(load.timings.batches).toBe(1)
  })

  it("reports git's message and ignores everything after a failure", async () => {
    const fake = fakeLoader()
    const { events, handlers } = recorder()
    const load = startLoad(fake.loader, undefined, handlers)
    fake.list.reject(
      "`git diff --name-status -z` failed (exit status: 128): fatal: not a git repository"
    )
    await load.done
    fake.send(batchOf("a.ts"))
    fake.stream.resolve(summaryOf(1))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(events).toEqual([
      "failed `git diff --name-status -z` failed (exit status: 128): fatal: not a git repository",
    ])
  })

  it("fails when the stream fails, even after some batches", async () => {
    const fake = fakeLoader()
    const { events, handlers } = recorder()
    const load = startLoad(fake.loader, undefined, handlers)
    fake.list.resolve(listed("a.ts"))
    fake.send(batchOf("a.ts"))
    fake.stream.reject(new Error("could not read git's output"))
    await load.done
    expect(events.at(-1)).toBe("failed could not read git's output")
  })

  it("keeps item ids unique across batches", async () => {
    const fake = fakeLoader()
    const { events, handlers } = recorder()
    const load = startLoad(fake.loader, undefined, handlers)
    fake.list.resolve(listed("link"))
    fake.send(batchOf("link"))
    fake.send(batchOf("link"))
    fake.stream.resolve(summaryOf(2))
    await load.done
    expect(events).toContain("batch diff:link#2")
  })

  it("tells which files were cut to their header and how large they are", async () => {
    const fake = fakeLoader()
    const sizes: Array<Array<[string, number]>> = []
    const load = startLoad(fake.loader, 10, {
      listed: noop,
      batch: noop,
      finished: (_summary, truncated) => sizes.push([...truncated]),
      failed: noop,
    })
    fake.list.resolve(listed("a.ts", "b.ts", "c.ts"))
    fake.send(batchOf("a.ts", "b.ts"))
    fake.send(batchOf("c.ts"))
    fake.stream.resolve({
      ...summaryOf(2),
      truncated: [
        { index: 1, bytes: 2_500_000 },
        { index: 2, bytes: 1_100_000 },
      ],
    })
    await load.done
    expect(sizes).toEqual([
      [
        ["b.ts", 2_500_000],
        ["c.ts", 1_100_000],
      ],
    ])
  })
})

describe("truncatedSizes", () => {
  it("ignores positions past the files that arrived", () => {
    const summary = { ...summaryOf(1), truncated: [{ index: 5, bytes: 1 }] }
    expect(truncatedSizes(summary, ["a.ts"]).size).toBe(0)
  })
})
