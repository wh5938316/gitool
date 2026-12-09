import type { Root } from "mdast"
import { describe, expect, it } from "vitest"

import {
  type MessageWorker,
  READ_LIMIT_MS,
  type Timers,
  readInWorker,
} from "@/features/commits/message-reader"

/** A worker that does what a test tells it to, and remembers what it was asked. */
function standIn() {
  const seen = { sent: [] as Array<string>, stopped: 0 }
  let handlers: Parameters<MessageWorker["listen"]>[0] | undefined
  const worker: MessageWorker = {
    listen: (given) => {
      handlers = given
    },
    send: (text) => {
      seen.sent.push(text)
    },
    stop: () => {
      seen.stopped += 1
    },
  }
  return {
    worker,
    seen,
    reply: (data: unknown) => handlers?.reply(data),
    fail: () => handlers?.fail(),
  }
}

/** Timers a test runs by hand. */
function handTimers() {
  const pending = new Map<number, { run: () => void; ms: number }>()
  let next = 0
  const timers: Timers = {
    set: (run, ms) => {
      next += 1
      pending.set(next, { run, ms })
      return next
    },
    clear: (timer) => {
      if (typeof timer === "number") pending.delete(timer)
    },
  }
  return {
    timers,
    pending,
    runAll: () => {
      for (const [id, { run }] of pending) {
        pending.delete(id)
        run()
      }
    },
  }
}

const TREE: Root = {
  type: "root",
  children: [{ type: "paragraph", children: [{ type: "text", value: "x" }] }],
}

describe("reading a message in a worker", () => {
  it("gives the tree the worker answers with, and stops it", async () => {
    const one = standIn()
    const clock = handTimers()
    const read = readInWorker("**x**", { start: () => one.worker, timers: clock.timers })
    expect(one.seen.sent).toEqual(["**x**"])
    expect([...clock.pending.values()].map((timer) => timer.ms)).toEqual([READ_LIMIT_MS])
    one.reply(TREE)
    await expect(read).resolves.toBe(TREE)
    expect(one.seen.stopped).toBe(1)
    expect(clock.pending.size).toBe(0)
  })

  it("gives up after the limit: plain text, and the worker is stopped", async () => {
    const one = standIn()
    const clock = handTimers()
    const read = readInWorker("*a_ ".repeat(16_000), {
      start: () => one.worker,
      timers: clock.timers,
    })
    clock.runAll()
    await expect(read).resolves.toBeNull()
    expect(one.seen.stopped).toBe(1)
    // An answer after that changes nothing.
    one.reply(TREE)
    await expect(read).resolves.toBeNull()
    expect(one.seen.stopped).toBe(1)
  })

  it("is plain text when the worker fails, cannot start or answers with something else", async () => {
    const failing = standIn()
    const read = readInWorker("x", { start: () => failing.worker, timers: handTimers().timers })
    failing.fail()
    await expect(read).resolves.toBeNull()
    expect(failing.seen.stopped).toBe(1)

    await expect(
      readInWorker("x", {
        start: () => {
          throw new Error("no workers here")
        },
        timers: handTimers().timers,
      })
    ).resolves.toBeNull()

    for (const answer of [null, "root", { type: "root" }, { type: "paragraph", children: [] }]) {
      const odd = standIn()
      const reading = readInWorker("x", { start: () => odd.worker, timers: handTimers().timers })
      odd.reply(answer)
      await expect(reading).resolves.toBeNull()
    }
  })

  it("stops the worker when nobody wants the answer any more", async () => {
    const one = standIn()
    const clock = handTimers()
    const wanted = new AbortController()
    const read = readInWorker("x", {
      start: () => one.worker,
      timers: clock.timers,
      signal: wanted.signal,
    })
    wanted.abort()
    await expect(read).resolves.toBeNull()
    expect(one.seen.stopped).toBe(1)
    expect(clock.pending.size).toBe(0)
    one.reply(TREE)
    expect(one.seen.stopped).toBe(1)

    // Already given up: no worker at all.
    let started = 0
    await expect(
      readInWorker("x", {
        start: () => {
          started += 1
          return standIn().worker
        },
        signal: AbortSignal.abort(),
      })
    ).resolves.toBeNull()
    expect(started).toBe(0)
  })
})
