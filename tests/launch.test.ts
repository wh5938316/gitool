import { PassThrough } from "node:stream"

import { describe, expect, it } from "vitest"

import {
  RESULT_MARKER,
  eachLine,
  failedBeforeVoid,
  findReport,
  frozenVoid,
  voidReason,
} from "../bench/launch.mjs"

/** Feeds `chunks` (bytes, split anywhere) through `eachLine` and collects the lines. */
async function linesOf(chunks: ReadonlyArray<Buffer>): Promise<Array<string>> {
  const stream = new PassThrough()
  const lines: Array<string> = []
  eachLine(stream, (line) => lines.push(line))
  const ended = new Promise((resolve) => stream.on("end", resolve))
  for (const chunk of chunks) stream.write(chunk)
  stream.end()
  await ended
  return lines
}

/** `text` as bytes, cut at every offset in `cuts`. */
function cut(text: string, cuts: ReadonlyArray<number>): Array<Buffer> {
  const bytes = Buffer.from(text, "utf8")
  const edges = [0, ...cuts, bytes.length]
  return edges.slice(1).map((end, index) => bytes.subarray(edges[index], end))
}

describe("eachLine", () => {
  it("passes on whole lines however the output is cut", async () => {
    const text = "[page] watch +34.3s: new-untracked\n[page] watch-cue new-untracked\nlast"
    // Cut inside the cue's line, as a pipe may deliver it.
    const lines = await linesOf(cut(text, [40, 52]))
    expect(lines).toEqual([
      "[page] watch +34.3s: new-untracked",
      "[page] watch-cue new-untracked",
      "last",
    ])
  })

  it("joins a UTF-8 character split between two chunks", async () => {
    const text = "a path: …/homebrew/bin/git — copied\n"
    const at = Buffer.from("a path: ", "utf8").length + 1
    expect(await linesOf(cut(text, [at]))).toEqual(["a path: …/homebrew/bin/git — copied"])
  })

  it("passes on one byte at a time", async () => {
    const text = "one\r\ntwo\n\nthree"
    const bytes = Buffer.from(text)
    const chunks = [...bytes].map((byte) => Buffer.from([byte]))
    expect(await linesOf(chunks)).toEqual(["one", "two", "", "three"])
  })
})

describe("findReport", () => {
  it("finds the report among other lines", () => {
    expect(findReport(["log", `${RESULT_MARKER}{"check":"x","checks":{}}`])).toEqual({
      check: "x",
      checks: {},
    })
  })

  it("says so when the report line is cut off", () => {
    expect(findReport([`${RESULT_MARKER}{"check":`])?.["error"]).toMatch(/not JSON/)
    expect(findReport(["nothing here"])).toBeUndefined()
  })
})

describe("a launch during which the machine slept", () => {
  const frozen = [{ at: "2026-01-01T00:00:00.000Z", seconds: 600 }]

  it("turns an error into a void run, keeping the error", () => {
    const report = frozenVoid({ error: "no report within 440 s" }, frozen, "untracked burst")
    expect(report["error"]).toBeUndefined()
    expect(report["errorWhileFrozen"]).toBe("no report within 440 s")
    expect(voidReason(report)).toBe(
      'the machine slept for 600 s during the launch (from 2026-01-01T00:00:00.000Z) at "untracked burst"'
    )
    expect(failedBeforeVoid(report)).toEqual([])
  })

  it("keeps failed checks failures, noting the sleep", () => {
    const report = frozenVoid({ checks: { a: true, b: false }, error: "failed: b" }, frozen, "step")
    expect(voidReason(report)).toBeUndefined()
    expect(report["error"]).toBe("failed: b")
    expect(report["frozen"]).toEqual(frozen)
  })

  it("counts a failure seen before a stop as a failure", () => {
    const report = frozenVoid(
      { checks: { a: false }, error: 'stopped at "x": timed out' },
      frozen,
      "x"
    )
    expect(failedBeforeVoid(report)).toEqual(["a"])
  })

  it("leaves a pass a pass, and a void run as the page said", () => {
    const pass = frozenVoid({ checks: { a: true } }, frozen, "step")
    expect(voidReason(pass)).toBeUndefined()
    expect(pass["frozen"]).toEqual(frozen)
    const page = { void: { reason: "no animation frame for 6 s", step: "s", failedBefore: ["x"] } }
    expect(failedBeforeVoid(frozenVoid(page, frozen, "step"))).toEqual(["x"])
  })
})
