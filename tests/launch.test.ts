import { PassThrough } from "node:stream"

import { describe, expect, it } from "vitest"

import {
  NOT_LAUNCHED_EXIT,
  ONE_DISPLAY_ENV,
  RESULT_MARKER,
  VOID_EXIT,
  displayVerdict,
  eachLine,
  failedBeforeVoid,
  findReport,
  frozenVoid,
  gateLaunch,
  judgePolicy,
  launchApp,
  parseClamshell,
  parseDisplays,
  policyLine,
  policyProblem,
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

/** A report's `policy` as a launch that met its policy cleanly gives it. */
const CLEAN_POLICY = {
  violations: 0,
  details: [],
  expected: 0,
  ipcFallbacks: 0,
  ipc: "custom-protocol",
  header: "default-src 'none'; script-src 'self' +2 script hashes",
  workerPolicy: { text: "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'", files: 12 },
  workers: [{ name: "highlight", path: "/assets/highlight-worker-A.js", stamped: true }],
}

describe("findReport", () => {
  it("finds the report among other lines", () => {
    const report = { check: "x", checks: {}, policy: CLEAN_POLICY }
    expect(findReport(["log", `${RESULT_MARKER}${JSON.stringify(report)}`])).toEqual(report)
  })

  it("fails a report that does not count the policy's violations", () => {
    expect(findReport([`${RESULT_MARKER}{"check":"x","checks":{}}`])?.["error"]).toMatch(
      /does not count the content security policy's violations/
    )
  })

  it("says so when the report line is cut off", () => {
    expect(findReport([`${RESULT_MARKER}{"check":`])?.["error"]).toMatch(/not JSON/)
    expect(findReport(["nothing here"])).toBeUndefined()
  })
})

describe("the content security policy, judged for every runner", () => {
  it("passes a clean launch", () => {
    expect(policyProblem({ policy: CLEAN_POLICY })).toBeUndefined()
    expect(policyLine({ policy: CLEAN_POLICY })).toMatch(/violations 0, .* ipc custom-protocol/)
  })

  it("fails any violation, naming the directive and where the blocked thing came from", () => {
    const policy = {
      ...CLEAN_POLICY,
      violations: 2,
      details: [
        { directive: "img-src", effective: "img-src", blocked: "https://a.test", count: 2 },
      ],
    }
    expect(policyProblem({ policy })).toBe(
      "2 content security policy violations (img-src blocked https://a.test ×2)"
    )
  })

  it("fails a page served without a policy, and calls that fell back to postMessage", () => {
    expect(policyProblem({ policy: { ...CLEAN_POLICY, header: null } })).toMatch(
      /served without a content security policy/
    )
    expect(policyProblem({ policy: { ...CLEAN_POLICY, ipc: "post-message" } })).toMatch(
      /by post-message, not ipc:/
    )
    expect(policyProblem({ policy: { ...CLEAN_POLICY, ipcFallbacks: 1 } })).toMatch(
      /gave up its ipc: protocol for postMessage \(1×\)/
    )
  })

  it("fails a launch in which no file, or not a worker's script, got the workers' policy", () => {
    expect(policyProblem({ policy: { ...CLEAN_POLICY, workerPolicy: undefined } })).toBe(
      "the report does not say what was served with the workers' policy"
    )
    expect(
      policyProblem({ policy: { ...CLEAN_POLICY, workerPolicy: { text: "", files: 3 } } })
    ).toBe("the report does not say what was served with the workers' policy")
    expect(
      policyProblem({
        policy: { ...CLEAN_POLICY, workerPolicy: { ...CLEAN_POLICY.workerPolicy, files: 0 } },
      })
    ).toBe("no file was served with the workers' policy")
    expect(policyProblem({ policy: { ...CLEAN_POLICY, workers: undefined } })).toBe(
      "the report does not list the workers the page started"
    )
    const workers = [
      ...CLEAN_POLICY.workers,
      { name: "message", path: "/assets/message-worker-B.js", stamped: false },
      { name: "policy-control", path: "/assets/policy-worker-C.js" },
    ]
    expect(policyProblem({ policy: { ...CLEAN_POLICY, workers } })).toBe(
      "the script of the message worker (/assets/message-worker-B.js), the policy-control worker (/assets/policy-worker-C.js) was served without the workers' policy"
    )
    // No worker started (most runners never highlight a diff): nothing to judge there.
    expect(policyProblem({ policy: { ...CLEAN_POLICY, workers: [] } })).toBeUndefined()
    expect(policyLine({ policy: CLEAN_POLICY })).toMatch(
      /files with the workers' policy 12, workers started 1 \(with the workers' policy 1\)$/
    )
  })

  it("says whether the engine fired the workers' control's violations, without judging it", () => {
    const unseen = { policy: { ...CLEAN_POLICY, workerEvents: "none fired" } }
    expect(policyProblem(unseen)).toBeUndefined()
    expect(policyLine(unseen)).toMatch(
      /\(with the workers' policy 1\); no violation was fired at the control worker, though what it tried was refused: a worker's violations cannot be seen here$/
    )
    expect(policyLine({ policy: { ...CLEAN_POLICY, workerEvents: "fired" } })).toMatch(
      /; the control worker's violations were fired at it and told to the page$/
    )
    expect(policyLine({ policy: { ...CLEAN_POLICY, workerEvents: "toString" } })).toMatch(
      /\(with the workers' policy 1\)$/
    )
  })

  it("fails a violation in a worker like one in the page", () => {
    const policy = {
      ...CLEAN_POLICY,
      violations: 1,
      details: [
        {
          directive: "script-src",
          effective: "script-src",
          blocked: "eval",
          worker: "highlight",
          count: 1,
        },
      ],
    }
    expect(policyProblem({ policy })).toBe(
      "1 content security policy violation (script-src blocked eval in the highlight worker ×1)"
    )
  })

  it("keeps the page's own error and adds the policy's", () => {
    expect(judgePolicy({ error: "a check failed", policy: { watching: false } }).error).toBe(
      "a check failed; the report does not count the content security policy's violations"
    )
    const clean = { check: "x", policy: CLEAN_POLICY }
    expect(judgePolicy(clean)).toBe(clean)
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

/** A system_profiler report with one entry per display, as `[online, mirrored]`. */
function profilerReport(displays: ReadonlyArray<[boolean, boolean]>): string {
  return JSON.stringify({
    SPDisplaysDataType: [
      {
        _name: "Synthetic GPU",
        spdisplays_ndrvs: displays.map(([online, mirrored], index) => ({
          _name: `Display ${index}`,
          spdisplays_mirror: mirrored ? "spdisplays_on" : "spdisplays_off",
          ...(online ? { spdisplays_online: "spdisplays_yes" } : {}),
        })),
      },
      { _name: "A GPU with nothing attached" },
    ],
  })
}

/** The verdict without the owner's override. */
const refused = (probe: Parameters<typeof displayVerdict>[0]) => displayVerdict(probe, {})

/** Stands in for process.exit: records the code and stops the caller, as exit would. */
function stoppingExit() {
  const codes: Array<number> = []
  const exit = (code: number): never => {
    codes.push(code)
    throw new Error(`exit ${code}`)
  }
  return { codes, exit }
}

describe("the display gate", () => {
  const twoOpen = { lid: "open", online: 2, mirrored: false } as const

  it("reads the lid from ioreg", () => {
    expect(parseClamshell('  | "AppleClamshellState" = No\n')).toBe("open")
    expect(parseClamshell('"AppleClamshellCausesSleep" = No\n"AppleClamshellState" = Yes')).toBe(
      "closed"
    )
    expect(parseClamshell("+-o Root  <class IORegistryEntry>\n")).toBeUndefined()
  })

  it("counts only displays that say they are online", () => {
    expect(
      parseDisplays(
        profilerReport([
          [true, false],
          [true, false],
        ])
      )
    ).toEqual({
      online: 2,
      mirrored: false,
    })
    expect(
      parseDisplays(
        profilerReport([
          [true, false],
          [false, false],
        ])
      )
    ).toEqual({
      online: 1,
      mirrored: false,
    })
    expect(
      parseDisplays(
        profilerReport([
          [true, true],
          [true, true],
        ])
      )?.mirrored
    ).toBe(true)
    expect(parseDisplays("not json")).toBeUndefined()
    expect(parseDisplays("{}")).toBeUndefined()
  })

  it("launches with the lid open and two displays, and refuses everything else", () => {
    expect(displayVerdict(twoOpen, {}).launch).toBe(true)
    const closed = refused({ ...twoOpen, lid: "closed" })
    expect(closed.launch).toBe(false)
    expect(closed.reason).toMatch(/^the lid is closed; set GITOOL_SELFTEST_ONE_DISPLAY_OK=1/)
    expect(refused({ ...twoOpen, online: 1 }).reason).toMatch(/^1 display is online/)
    expect(refused({ ...twoOpen, mirrored: true }).reason).toMatch(/mirror each other/)
    expect(refused({ online: 2 }).reason).toMatch(/no lid was found/)
    expect(refused({ problem: "ioreg failed" })).toEqual({ launch: false, reason: "ioreg failed" })
    expect(refused(undefined).launch).toBe(false)
  })

  it("lets the owner's override allow one display, but not none", () => {
    const override = { [ONE_DISPLAY_ENV]: "1" }
    expect(displayVerdict({ lid: "closed", online: 1 }, override).launch).toBe(true)
    expect(displayVerdict({ online: 1 }, override).launch).toBe(true)
    expect(displayVerdict({ lid: "open", online: 0 }, override).launch).toBe(false)
    expect(displayVerdict({ problem: "no answer" }, override).launch).toBe(false)
    // Only "1" counts: a stray value is not the owner's word.
    expect(displayVerdict({ lid: "open", online: 1 }, { [ONE_DISPLAY_ENV]: "yes" }).launch).toBe(
      false
    )
  })

  it("ends the runner, unlaunched, with its own exit code and outcome line", () => {
    const { codes, exit } = stoppingExit()
    const lines: Array<string> = []
    expect(() =>
      gateLaunch({
        name: "shots self-test",
        probe: () => ({ lid: "open", online: 1 }),
        env: {},
        exit,
        log: (line) => lines.push(line),
      })
    ).toThrow("exit 5")
    expect(codes).toEqual([NOT_LAUNCHED_EXIT])
    expect(NOT_LAUNCHED_EXIT).not.toBe(VOID_EXIT)
    expect([0, 1, 2, 3, 4]).not.toContain(NOT_LAUNCHED_EXIT)
    expect(lines).toEqual([expect.stringMatching(/^shots self-test: NOT LAUNCHED \(1 display/)])
    const verdict = gateLaunch({ name: "x", probe: () => twoOpen, env: {}, exit, log: () => {} })
    expect(verdict.launch).toBe(true)
    expect(codes).toEqual([NOT_LAUNCHED_EXIT])
  })

  it("asks before every launch and starts nothing when refused", async () => {
    let asked = 0
    let spawned = 0
    const { codes, exit } = stoppingExit()
    const launch = () =>
      launchApp({
        app: "/nonexistent/gitool-launch-test",
        env: {},
        check: "ping",
        echo: false,
        onSpawn: () => {
          spawned += 1
        },
        gate: {
          probe: () => {
            asked += 1
            return { lid: "closed", online: 1 }
          },
          env: {},
          exit,
          log: () => {},
        },
      })
    await expect(launch()).rejects.toThrow("exit 5")
    await expect(launch()).rejects.toThrow("exit 5")
    expect(asked).toBe(2)
    expect(spawned).toBe(0)
    expect(codes).toEqual([NOT_LAUNCHED_EXIT, NOT_LAUNCHED_EXIT])
  })
})
