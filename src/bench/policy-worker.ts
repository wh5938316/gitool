// oxlint-disable-next-line import/no-unassigned-import -- run for its listener, first, as in every worker of the app's own
import "@/lib/worker-policy-watch"
import {
  CHUNK_MARK,
  type HeardViolation,
  type Outcome,
  PROBE_ORIGIN,
  type WorkerControlAnswer,
} from "@/bench/worker-control"
import { directiveName, violationOrigin } from "@/lib/policy-violation"

// Self-test only: the workers' content security policy control, started by `ping`
// (src/bench/policy.ts). Tries what the workers' policy must refuse and what it must allow,
// and answers with how each attempt ended and the violations it heard. Nothing it asks for can
// answer: the outside address is a reserved name that never resolves. Then it dispatches a
// violation event of its own (the probe, worker-control.ts), which shows whether the watch and
// the channel carry one to the page whether or not the engine fires real ones.

/** How long the worker waits for the violation events after its attempts. */
const HEARD_WAIT_MS = 2000
/** The violations the attempts should cause: two fetches, eval, new Function, one import. */
const EXPECTED_VIOLATIONS = 5
/** The smallest valid WebAssembly module: the magic number and version 1. */
const EMPTY_MODULE = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00])

const heard: Array<HeardViolation> = []
let probeHeard = false
globalThis.addEventListener("securitypolicyviolation", (event) => {
  const blocked = violationOrigin(event.blockedURI)
  if (blocked === PROBE_ORIGIN) {
    probeHeard = true
    return
  }
  heard.push({
    blocked,
    effective: directiveName(event.effectiveDirective),
    disposition: event.disposition,
  })
})

/** The `csp-violation` reports, if the worker has `ReportingObserver`; only reported. */
const reports: Array<HeardViolation> = []
const reportingObserver = typeof ReportingObserver === "function"
const observer = reportingObserver
  ? new ReportingObserver((found) => keepReports(found), {
      types: ["csp-violation"],
      buffered: true,
    })
  : undefined
observer?.observe()

function keepReports(found: ReadonlyArray<Report>) {
  for (const report of found) {
    const body: unknown = report.body
    if (typeof body !== "object" || body === null) continue
    const disposition: unknown = Reflect.get(body, "disposition")
    reports.push({
      blocked: violationOrigin(Reflect.get(body, "blockedURL")),
      effective: directiveName(Reflect.get(body, "effectiveDirective")),
      disposition: typeof disposition === "string" ? disposition : "",
    })
  }
}

/** Dispatches the probe at the worker, as the engine would a violation of `connect-src`. */
function dispatchProbe(token: string): boolean {
  const init = {
    blockedURI: `${PROBE_ORIGIN}/${token}`,
    violatedDirective: "connect-src",
    effectiveDirective: "connect-src",
    disposition: "report" as const,
  }
  const eventConstructor = typeof SecurityPolicyViolationEvent === "function"
  const event = eventConstructor
    ? new SecurityPolicyViolationEvent("securitypolicyviolation", init)
    : Object.assign(new Event("securitypolicyviolation"), init)
  globalThis.dispatchEvent(event)
  return eventConstructor
}

async function attempt(work: () => unknown): Promise<Outcome> {
  try {
    await work()
    return "allowed"
  } catch {
    return "refused"
  }
}

async function ownChunk(): Promise<WorkerControlAnswer["ownChunk"]> {
  try {
    const chunk = await import("@/bench/policy-worker-chunk")
    return chunk.MARK === CHUNK_MARK ? "loaded" : "wrong"
  } catch {
    return "refused"
  }
}

async function tryEverything(origin: string, token: string): Promise<WorkerControlAnswer> {
  const outsideFetch = await attempt(() => fetch(`${origin}/${token}`, { cache: "no-store" }))
  const ownFetch = await attempt(async () => {
    const response = await fetch(globalThis.location.href, { cache: "no-store" })
    await response.arrayBuffer()
  })
  // oxlint-disable-next-line no-eval -- the control: the workers' policy must refuse this
  const evalOutcome = await attempt(() => (0, eval)("1"))
  // oxlint-disable-next-line typescript/no-implied-eval, typescript/no-unsafe-call -- the control: the workers' policy must refuse this
  const newFunction = await attempt(() => new Function("return 1")())
  const outsideImport = await attempt(() => import(/* @vite-ignore */ `${origin}/${token}.js`))
  const webAssembly = await attempt(() => WebAssembly.compile(EMPTY_MODULE))
  const chunk = await ownChunk()
  // The events may come a task after the attempts that caused them.
  const deadline = performance.now() + HEARD_WAIT_MS
  while (heard.length < EXPECTED_VIOLATIONS && performance.now() < deadline)
    await new Promise((resolve) => setTimeout(resolve, 20))
  if (observer !== undefined) keepReports(observer.takeRecords())
  const eventConstructor = dispatchProbe(token)
  const place = globalThis.location
  return {
    self: `${place.protocol}//${place.host}`,
    outsideFetch,
    ownFetch,
    eval: evalOutcome,
    newFunction,
    outsideImport,
    webAssembly,
    ownChunk: chunk,
    heard: [...heard],
    probe: { eventConstructor, heard: probeHeard, reportingObserver, reports: [...reports] },
  }
}

globalThis.addEventListener("message", (event: MessageEvent<unknown>) => {
  const ask = event.data
  if (typeof ask !== "object" || ask === null) return
  const origin: unknown = Reflect.get(ask, "origin")
  const token: unknown = Reflect.get(ask, "token")
  if (typeof origin !== "string" || typeof token !== "string") return
  void tryEverything(origin, token).then((answer) => {
    // oxlint-disable-next-line unicorn/require-post-message-target-origin -- a worker's postMessage has no target origin
    globalThis.postMessage(answer)
  })
})
