// What the app keeps of a content security policy violation in one of its workers, and how it
// reaches the page. Shared by the workers (worker-policy-watch.ts) and the self-tests
// (src/bench/policy.ts): no page code in here, a worker imports it.
//
// Only where the blocked thing came from (a scheme and host, or the browser's keyword for it,
// such as `eval` or `inline`) and which directive refused it are kept, as in
// src-tauri/src/selftest-csp.js for the page: never the address itself, the sample of code the
// event carries or anything else.

/** The BroadcastChannel the workers tell their violations on (the page listens in self-tests). */
export const WORKER_POLICY_CHANNEL = "gitool-worker-policy"

/** One violation in a worker, as the page gets it. */
export interface WorkerViolation {
  /** The worker's name (`WorkerName` in workers.ts), as it was started. */
  readonly worker: string
  /** Where the blocked thing came from: `scheme://host`, or the browser's keyword for it. */
  readonly blocked: string
  readonly directive: string
  readonly effective: string
}

/** At most this many characters of any field cross to the page. */
const LONGEST = 100

/** The blocked URI as its origin, or the browser's keyword for what was blocked. */
export function violationOrigin(uri: unknown): string {
  if (typeof uri !== "string" || uri === "") return "(none)"
  if (/^[a-z][a-z-]*$/.test(uri)) return uri
  try {
    const url = new URL(uri)
    return url.host === "" ? url.protocol : `${url.protocol}//${url.host}`
  } catch {
    return "(not a URL)"
  }
}

/** A directive's name, without the sources an older form of the event puts after it. */
export function directiveName(directive: unknown): string {
  return typeof directive === "string" ? (directive.trim().split(/\s+/)[0] ?? "") : ""
}

/** What is kept of `event`, a violation in the worker called `worker`. */
export function describeViolation(
  worker: string,
  event: Pick<
    SecurityPolicyViolationEvent,
    "blockedURI" | "violatedDirective" | "effectiveDirective"
  >
): WorkerViolation {
  return {
    worker: worker.slice(0, LONGEST),
    blocked: violationOrigin(event.blockedURI).slice(0, LONGEST),
    directive: directiveName(event.violatedDirective).slice(0, LONGEST),
    effective: directiveName(event.effectiveDirective).slice(0, LONGEST),
  }
}

/**
 * A message on the channel as a violation, or undefined when it is not one: anything else on
 * the channel, or a field that is not a short string, is dropped.
 */
export function readWorkerViolation(data: unknown): WorkerViolation | undefined {
  if (typeof data !== "object" || data === null) return undefined
  const fields = ["worker", "blocked", "directive", "effective"] as const
  const values = fields.map((field): unknown =>
    field in data ? Reflect.get(data, field) : undefined
  )
  if (!values.every((value) => typeof value === "string" && value.length <= LONGEST))
    return undefined
  const [worker, blocked, directive, effective] = values.map(String)
  return {
    worker: worker ?? "",
    blocked: blocked ?? "",
    directive: directive ?? "",
    effective: effective ?? "",
  }
}
