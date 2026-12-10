import { describe, expect, it } from "vitest"

import { describeViolation, readWorkerViolation, violationOrigin } from "@/lib/policy-violation"

describe("what is kept of a violation in a worker", () => {
  it("keeps where the blocked thing came from, never the address itself", () => {
    expect(violationOrigin("https://a.example.invalid/secret/path?q=1#f")).toBe(
      "https://a.example.invalid"
    )
    expect(violationOrigin("tauri://localhost/assets/worker-ABC.js")).toBe("tauri://localhost")
    expect(violationOrigin("eval")).toBe("eval")
    expect(violationOrigin("data:text/plain,hello")).toBe("data:")
    expect(violationOrigin("")).toBe("(none)")
    expect(violationOrigin(undefined)).toBe("(none)")
  })

  it("keeps the directive's name only, and the worker's name, cut short", () => {
    expect(
      describeViolation("highlight", {
        blockedURI: "https://a.example.invalid/x.js",
        violatedDirective: "script-src 'self' 'wasm-unsafe-eval'",
        effectiveDirective: "script-src-elem",
      })
    ).toEqual({
      worker: "highlight",
      blocked: "https://a.example.invalid",
      directive: "script-src",
      effective: "script-src-elem",
    })
    expect(
      describeViolation("w".repeat(500), {
        blockedURI: "eval",
        violatedDirective: "",
        effectiveDirective: "",
      }).worker
    ).toHaveLength(100)
  })

  it("takes from the channel only what has the shape of one", () => {
    const one = {
      worker: "message",
      blocked: "eval",
      directive: "script-src",
      effective: "script-src",
    }
    expect(readWorkerViolation(one)).toEqual(one)
    expect(readWorkerViolation({ ...one, extra: "dropped" })).toEqual(one)
    expect(readWorkerViolation({ ...one, blocked: 1 })).toBeUndefined()
    expect(readWorkerViolation({ ...one, blocked: "x".repeat(101) })).toBeUndefined()
    expect(readWorkerViolation("eval")).toBeUndefined()
    expect(readWorkerViolation(null)).toBeUndefined()
  })
})
