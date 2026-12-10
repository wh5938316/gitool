import { describe, expect, it } from "vitest"

import {
  PROBE_ORIGIN,
  type WorkerControlAnswer,
  judgeWorkerControl,
  readWorkerControlAnswer,
  workerViolationsSeen,
} from "@/bench/worker-control"

const OUTSIDE = "https://csp-control.example.invalid"
const SELF = "tauri://localhost"

/** What the control worker answers under the workers' policy. */
const UNDER_THE_POLICY: WorkerControlAnswer = {
  self: SELF,
  outsideFetch: "refused",
  ownFetch: "refused",
  eval: "refused",
  newFunction: "refused",
  outsideImport: "refused",
  webAssembly: "allowed",
  ownChunk: "loaded",
  heard: [
    { blocked: OUTSIDE, effective: "connect-src", disposition: "enforce" },
    { blocked: SELF, effective: "connect-src", disposition: "enforce" },
    { blocked: "eval", effective: "script-src", disposition: "enforce" },
    { blocked: "eval", effective: "script-src", disposition: "enforce" },
    { blocked: OUTSIDE, effective: "script-src-elem", disposition: "enforce" },
  ],
  probe: { eventConstructor: true, heard: true, reportingObserver: true, reports: [] },
}

/** The probe as the page gets it on the workers' channel. */
const PROBE_TOLD = { blocked: PROBE_ORIGIN, effective: "connect-src" }

const toldAll = [
  ...UNDER_THE_POLICY.heard.map(({ blocked, effective }) => ({ blocked, effective })),
  PROBE_TOLD,
]

/** As WebKit was seen to do: the refusals happen, and no violation is fired at the worker. */
const NONE_FIRED: WorkerControlAnswer = { ...UNDER_THE_POLICY, heard: [] }

const failing = (checks: Record<string, boolean>) =>
  Object.entries(checks)
    .filter(([, ok]) => !ok)
    .map(([name]) => name)

describe("the workers' policy control", () => {
  it("passes a worker under the policy whose violations reached the page", () => {
    expect(failing(judgeWorkerControl(UNDER_THE_POLICY, toldAll, OUTSIDE))).toEqual([])
  })

  it("fails a worker under no policy at all, though the outside address fails there too", () => {
    // What a worker without a policy answers: the reserved name never resolves, so the outside
    // fetch and import fail all the same, and no violation is fired; the probe still travels.
    const unguarded: WorkerControlAnswer = {
      ...UNDER_THE_POLICY,
      ownFetch: "allowed",
      eval: "allowed",
      newFunction: "allowed",
      heard: [],
    }
    expect(failing(judgeWorkerControl(unguarded, [PROBE_TOLD], OUTSIDE))).toEqual([
      "workerEvalRefused",
      "workerNewFunctionRefused",
      "workerOwnFetchRefused",
    ])
  })

  it("judges the way without the engine's events when it fires none, and says so", () => {
    const checks = judgeWorkerControl(NONE_FIRED, [PROBE_TOLD], OUTSIDE)
    expect(failing(checks)).toEqual([])
    expect(Object.keys(checks).filter((name) => name.startsWith("workerHeard"))).toEqual([])
    expect(workerViolationsSeen(NONE_FIRED)).toBe(false)
    expect(workerViolationsSeen(UNDER_THE_POLICY)).toBe(true)
  })

  it("fails a watch or a channel that does not carry the probe, whatever the engine fires", () => {
    expect(failing(judgeWorkerControl(NONE_FIRED, [], OUTSIDE))).toEqual(["workerProbeToldThePage"])
    const deaf: WorkerControlAnswer = {
      ...NONE_FIRED,
      probe: { ...NONE_FIRED.probe, heard: false },
    }
    expect(failing(judgeWorkerControl(deaf, [], OUTSIDE))).toEqual([
      "workerProbeHeard",
      "workerProbeToldThePage",
    ])
    expect(failing(judgeWorkerControl(UNDER_THE_POLICY, toldAll.slice(0, -1), OUTSIDE))).toEqual([
      "workerProbeToldThePage",
    ])
  })

  it("once any violation is fired, wants every kind, and each told to the page", () => {
    const evalOnly: WorkerControlAnswer = {
      ...UNDER_THE_POLICY,
      heard: UNDER_THE_POLICY.heard.filter((violation) => violation.blocked === "eval"),
    }
    expect(failing(judgeWorkerControl(evalOnly, toldAll, OUTSIDE))).toEqual([
      "workerHeardOwnFetch",
      "workerHeardOutsideFetch",
      "workerHeardOutsideImport",
    ])
    const toldOnlyEval = [{ blocked: "eval", effective: "script-src" }, PROBE_TOLD]
    expect(failing(judgeWorkerControl(UNDER_THE_POLICY, toldOnlyEval, OUTSIDE))).toEqual([
      "workerToldThePage",
    ])
  })

  it("fails a policy that stops the highlighter: no WebAssembly, no chunk of the app's own", () => {
    const tooStrict: WorkerControlAnswer = {
      ...UNDER_THE_POLICY,
      webAssembly: "refused",
      ownChunk: "refused",
    }
    expect(failing(judgeWorkerControl(tooStrict, toldAll, OUTSIDE))).toEqual([
      "workerCompilesWebAssembly",
      "workerLoadsOwnChunk",
    ])
  })

  it("fails a policy that only reports, and violations that never reached the page", () => {
    const reportOnly: WorkerControlAnswer = {
      ...UNDER_THE_POLICY,
      heard: UNDER_THE_POLICY.heard.map((violation) => ({ ...violation, disposition: "report" })),
    }
    expect(failing(judgeWorkerControl(reportOnly, [], OUTSIDE))).toEqual([
      "workerProbeToldThePage",
      "workerHeardEnforced",
      "workerToldThePage",
    ])
  })

  it("fails a control that never answered", () => {
    expect(judgeWorkerControl(undefined, toldAll, OUTSIDE)).toEqual({
      workerControlAnswered: false,
    })
  })

  it("reads the worker's answer, and nothing of another shape", () => {
    expect(readWorkerControlAnswer(structuredClone(UNDER_THE_POLICY))).toEqual(UNDER_THE_POLICY)
    expect(readWorkerControlAnswer(null)).toBeUndefined()
    expect(readWorkerControlAnswer({ ...UNDER_THE_POLICY, eval: "maybe" })).toBeUndefined()
    expect(
      readWorkerControlAnswer({ ...UNDER_THE_POLICY, heard: [{ blocked: 1 }] })
    ).toBeUndefined()
    expect(readWorkerControlAnswer({ ...UNDER_THE_POLICY, probe: undefined })).toBeUndefined()
    expect(
      readWorkerControlAnswer({
        ...UNDER_THE_POLICY,
        probe: { ...UNDER_THE_POLICY.probe, reports: [{ blocked: "x" }] },
      })
    ).toBeUndefined()
  })
})
