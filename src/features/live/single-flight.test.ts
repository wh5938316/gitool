import { describe, expect, it } from "vitest"

import { SingleFlight } from "@/features/live/single-flight"

const noop = () => {}

/** A promise and the function that settles it. */
function later() {
  let resolve: () => void = noop
  const promise = new Promise<void>((settle) => {
    resolve = settle
  })
  return { promise, resolve }
}

describe("SingleFlight", () => {
  it("never runs a key twice at once, and merges what arrives meanwhile into one more run", async () => {
    const runs: Array<Array<string>> = []
    const gates: Array<ReturnType<typeof later>> = []
    let running = 0
    let most = 0
    const flight = new SingleFlight<Array<string>>(
      (queued, incoming) => [...queued, ...incoming],
      async (_key, value) => {
        running += 1
        most = Math.max(most, running)
        runs.push(value)
        const gate = later()
        gates.push(gate)
        await gate.promise
        running -= 1
      }
    )
    flight.request("repo", ["a"])
    flight.request("repo", ["b"])
    flight.request("repo", ["c"])
    expect(runs).toEqual([["a"]])
    expect(flight.busy("repo")).toBe(true)
    gates[0]?.resolve()
    await Promise.resolve()
    await Promise.resolve()
    expect(runs).toEqual([["a"], ["b", "c"]])
    gates[1]?.resolve()
    await flight.idle()
    expect(runs).toHaveLength(2)
    expect(most).toBe(1)
    expect(flight.busy("repo")).toBe(false)
  })

  it("runs different keys independently and keeps going after a failure", async () => {
    const seen: Array<string> = []
    const flight = new SingleFlight<number>(
      (a, b) => a + b,
      (key, value) => {
        seen.push(`${key}:${value}`)
        return key === "bad" ? Promise.reject(new Error("no")) : Promise.resolve()
      }
    )
    flight.request("bad", 1)
    flight.request("good", 2)
    flight.request("bad", 3)
    await flight.idle()
    expect(seen.toSorted()).toEqual(["bad:1", "bad:3", "good:2"])
  })
})
