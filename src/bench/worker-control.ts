import type { WorkerViolation } from "@/lib/policy-violation"

// The workers' content security policy control (`ping`, src/bench/policy.ts): what the control
// worker (policy-worker.ts) tried, and the verdict on it. No page code in here, the worker
// imports it.

/** How one attempt in the worker ended. */
export type Outcome = "allowed" | "refused"

/** What the page asks the control worker to try. */
export interface WorkerControlAsk {
  /** A reserved address that never resolves (`.invalid`), so that nothing could answer. */
  readonly origin: string
  /** Makes each attempt's address unique. */
  readonly token: string
}

/** A violation as the control worker heard it, at itself. */
export interface HeardViolation {
  readonly blocked: string
  readonly effective: string
  readonly disposition: string
}

/**
 * The probe of the way a violation travels, apart from whether the engine fires it: an event of
 * the same type dispatched at the worker by the control itself, blocking `PROBE_ORIGIN`. It goes
 * through the same listeners as a real one (the worker's watch and the channel), so it tells a
 * broken watch or channel from an engine that never fires a worker's violations at its scripts.
 */
export interface WorkerControlProbe {
  /** Whether the worker has `SecurityPolicyViolationEvent` (else a plain event carries it). */
  readonly eventConstructor: boolean
  /** Whether the control's own listener heard the probe (dispatching is synchronous). */
  readonly heard: boolean
  /** Whether the worker has `ReportingObserver`; another way violations may be seen. */
  readonly reportingObserver: boolean
  /** The `csp-violation` reports it observed meanwhile; only reported. */
  readonly reports: ReadonlyArray<HeardViolation>
}

/** What the control worker tried and heard. */
export interface WorkerControlAnswer {
  /** The worker's own origin (`scheme://host`): where its own script came from. */
  readonly self: string
  /** `fetch` of the outside address: refused without a policy too (it never resolves). */
  readonly outsideFetch: Outcome
  /** `fetch` of the worker's own script: only `connect-src` refuses it. */
  readonly ownFetch: Outcome
  readonly eval: Outcome
  readonly newFunction: Outcome
  /** `import()` from the outside address: refused without a policy too. */
  readonly outsideImport: Outcome
  /** Compiling a WebAssembly module: the highlighter must be able to. */
  readonly webAssembly: Outcome
  /** `import()` of a module of the app's own, built as a chunk of its own, as grammars are. */
  readonly ownChunk: "loaded" | "refused" | "wrong"
  /** The violations the engine fired at the worker, the probe not among them. */
  readonly heard: ReadonlyArray<HeardViolation>
  readonly probe: WorkerControlProbe
}

/** What the chunk the control worker imports exports, so that a wrong file is told apart. */
export const CHUNK_MARK: string = "policy-worker-chunk"

/** What the probe says it blocked: a reserved name, apart from the control's real address. */
export const PROBE_ORIGIN = "https://csp-probe.example.invalid"

const OUTCOMES: ReadonlyArray<unknown> = ["allowed", "refused"]
const isOutcome = (value: unknown): value is Outcome => OUTCOMES.includes(value)

function field(data: object, name: string): unknown {
  return name in data ? Reflect.get(data, name) : undefined
}

/** The control worker's message as an answer, or undefined when it is not one. */
export function readWorkerControlAnswer(data: unknown): WorkerControlAnswer | undefined {
  if (typeof data !== "object" || data === null) return undefined
  const self = field(data, "self")
  const outcomes = [
    "outsideFetch",
    "ownFetch",
    "eval",
    "newFunction",
    "outsideImport",
    "webAssembly",
  ].map((name) => field(data, name))
  const ownChunk = field(data, "ownChunk")
  const heard = field(data, "heard")
  if (typeof self !== "string" || !Array.isArray(heard)) return undefined
  const [outsideFetch, ownFetch, evalOutcome, newFunction, outsideImport, webAssembly] = outcomes
  if (
    !isOutcome(outsideFetch) ||
    !isOutcome(ownFetch) ||
    !isOutcome(evalOutcome) ||
    !isOutcome(newFunction) ||
    !isOutcome(outsideImport) ||
    !isOutcome(webAssembly) ||
    (ownChunk !== "loaded" && ownChunk !== "refused" && ownChunk !== "wrong")
  )
    return undefined
  const kept = readHeard(heard)
  const probe = field(data, "probe")
  if (kept === undefined || typeof probe !== "object" || probe === null) return undefined
  const [eventConstructor, probeHeard, reportingObserver] = [
    "eventConstructor",
    "heard",
    "reportingObserver",
  ].map((name) => field(probe, name))
  const reports = readHeard(field(probe, "reports"))
  if (
    typeof eventConstructor !== "boolean" ||
    typeof probeHeard !== "boolean" ||
    typeof reportingObserver !== "boolean" ||
    reports === undefined
  )
    return undefined
  return {
    self,
    outsideFetch,
    ownFetch,
    eval: evalOutcome,
    newFunction,
    outsideImport,
    webAssembly,
    ownChunk,
    heard: kept,
    probe: { eventConstructor, heard: probeHeard, reportingObserver, reports },
  }
}

function readHeard(list: unknown): Array<HeardViolation> | undefined {
  if (!Array.isArray(list)) return undefined
  const kept: Array<HeardViolation> = []
  const entries: ReadonlyArray<unknown> = list
  for (const entry of entries) {
    if (typeof entry !== "object" || entry === null) return undefined
    const [blocked, effective, disposition] = ["blocked", "effective", "disposition"].map((name) =>
      field(entry, name)
    )
    if (
      typeof blocked !== "string" ||
      typeof effective !== "string" ||
      typeof disposition !== "string"
    )
      return undefined
    kept.push({ blocked, effective, disposition })
  }
  return kept
}

/** Whether `list` has a violation of `directive` (or a narrower form of it) blocking `blocked`. */
const among = (
  list: ReadonlyArray<{ readonly blocked: string; readonly effective: string }>,
  directive: string,
  blocked: string
) =>
  list.some(
    (violation) => violation.effective.startsWith(directive) && violation.blocked === blocked
  )

/**
 * The verdict on the control: each check must hold for the worker to be under the workers'
 * policy and for its violations to reach the page.
 *
 * - Refused: what the worker could not do. `eval`, `new Function` and fetching its own script
 *   succeed in a worker without a policy (seen 2026-12-09 in a `ping` with the workers' header
 *   switched off: the page's policy does not reach the worker), so these tell a policy from
 *   none on their own; the
 *   outside address fails either way (it never resolves), so its refusals count only with
 *   the violation heard for them.
 * - Allowed: compiling WebAssembly and importing a chunk of the app's own, without which the
 *   highlighter could not work.
 * - The way: the probe was heard in the worker and reached the page on the channel the real
 *   workers use (`told`, the violations from the control worker the page got). Always judged.
 * - Heard and told: once the engine fires any violation at the worker, every kind the control
 *   caused, enforced, and each of them told to the page. When it fires none (WebKit was seen
 *   not to, though the refusals happen), these are not judged: `workerViolationsSeen` says so
 *   and the report carries it, since a real worker's violation cannot be seen then either.
 */
export function judgeWorkerControl(
  answer: WorkerControlAnswer | undefined,
  told: ReadonlyArray<Pick<WorkerViolation, "blocked" | "effective">>,
  outsideOrigin: string
): Record<string, boolean> {
  if (answer === undefined) return { workerControlAnswered: false }
  const theWay = {
    workerProbeHeard: answer.probe.heard,
    workerProbeToldThePage: among(told, "connect-src", PROBE_ORIGIN),
  }
  const refusedAndAllowed = {
    workerControlAnswered: true,
    workerEvalRefused: answer.eval === "refused",
    workerNewFunctionRefused: answer.newFunction === "refused",
    workerOwnFetchRefused: answer.ownFetch === "refused",
    workerOutsideFetchRefused: answer.outsideFetch === "refused",
    workerOutsideImportRefused: answer.outsideImport === "refused",
    workerCompilesWebAssembly: answer.webAssembly === "allowed",
    workerLoadsOwnChunk: answer.ownChunk === "loaded",
    ...theWay,
  }
  if (!workerViolationsSeen(answer)) return refusedAndAllowed
  return {
    ...refusedAndAllowed,
    workerHeardEval: among(answer.heard, "script-src", "eval"),
    workerHeardOwnFetch: among(answer.heard, "connect-src", answer.self),
    workerHeardOutsideFetch: among(answer.heard, "connect-src", outsideOrigin),
    workerHeardOutsideImport: among(answer.heard, "script-src", outsideOrigin),
    workerHeardEnforced:
      answer.heard.length > 0 &&
      answer.heard.every((violation) => violation.disposition === "enforce"),
    workerToldThePage: answer.heard.every((violation) =>
      among(told, violation.effective, violation.blocked)
    ),
  }
}

/** Whether the engine fired any of the control's violations at the worker. */
export const workerViolationsSeen = (answer: WorkerControlAnswer): boolean =>
  answer.heard.length > 0
