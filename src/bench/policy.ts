// oxlint-disable-next-line import/default -- Vite turns a `?worker&url` import into a default-exported URL
import PolicyWorkerUrl from "@/bench/policy-worker.ts?worker&url"
import {
  type WorkerControlAnswer,
  judgeWorkerControl,
  readWorkerControlAnswer,
  workerViolationsSeen,
} from "@/bench/worker-control"
import { iconUrl } from "@/features/diff/file-icons"
import { backend } from "@/lib/backend"
import { WORKER_POLICY_CHANNEL, readWorkerViolation } from "@/lib/policy-violation"
import { type WorkerName, startWorker, startedWorkers } from "@/lib/workers"

// The page's content security policy (src-tauri/tauri.conf.json, `app.security.csp`) as the
// self-tests see it. Every violation is kept from the page's first moment by a script the app
// puts in only in self-test mode (src-tauri/src/selftest-csp.js); here they are logged and
// counted into every report, and bench/launch.mjs fails a launch that saw any. The app's
// workers run under a policy of their own (src-tauri/src/worker_policy.rs); a violation in one
// is fired at the worker, which tells it on a channel (src/lib/worker-policy-watch.ts) that is
// heard here and counted the same way, where the engine fires it at all (see `workerControl`).

/** What selftest-csp.js keeps of one violation; nothing of the page or the full address. */
export interface PolicyViolation {
  /** Where the blocked thing came from: `scheme://host`, or the browser's keyword for it. */
  readonly blocked: string
  readonly directive: string
  readonly effective: string
  /** The worker it happened in (its name); absent for the page's own. */
  readonly worker?: string
}

interface PolicyWatch {
  readonly seen: ReadonlyArray<PolicyViolation>
  readonly ipcFallbacks: number
  listen(listener: (violation: PolicyViolation) => void): () => void
  /** Keeps a violation in one of the app's workers, told on their channel. */
  record(violation: PolicyViolation): PolicyViolation
}

declare global {
  interface Window {
    /** Set by selftest-csp.js, in self-test mode only. */
    readonly gitoolPolicyWatch?: PolicyWatch
  }
}

/** The control's address: a reserved name that never resolves, so nothing could answer. */
const CONTROL_ORIGIN = "https://csp-control.example.invalid"
/** At most this many kinds of violation are listed in a report (all are counted). */
const MOST_LISTED = 50
/** How long the control waits for each of its images and for the violation. */
const CONTROL_WAIT_MS = 5000

/** The workers' control (policy-worker.ts): every violation in it is provoked on purpose. */
const CONTROL_WORKER: WorkerName = "policy-control"

/** The violations the control provoked on purpose: logged and reported, never counted. */
const expected = new Set<PolicyViolation>()

/** Where the workers tell their violations; held for the page's life. */
let workerChannel: BroadcastChannel | undefined

/**
 * Whether the engine fired the workers' control's violations at it (`ping` only): when it fires
 * none, a real worker's violation cannot be seen either, and every report of the launch says so.
 */
let workerEvents: "fired" | "none fired" | undefined

const isExpected = (violation: PolicyViolation) =>
  expected.has(violation) || violation.worker === CONTROL_WORKER

const describe = (violation: PolicyViolation) =>
  `${violation.effective || violation.directive} blocked ${violation.blocked}${violation.worker === undefined ? "" : ` in the ${violation.worker} worker`}`

function say(violation: PolicyViolation) {
  const whose =
    violation.blocked === CONTROL_ORIGIN || violation.worker === CONTROL_WORKER
      ? " (the control's, expected)"
      : ""
  void backend.selftestLog(`policy violation: ${describe(violation)}${whose}`)
}

/**
 * Logs every violation the page has seen so far and every later one, through the backend's
 * log (the process's stderr), as the directive and where the blocked thing came from.
 */
export function forwardPolicyViolations(): void {
  const watch = window.gitoolPolicyWatch
  if (watch === undefined) {
    void backend.selftestLog("policy: the violation watch is missing (selftest-csp.js)")
    return
  }
  for (const violation of watch.seen) say(violation)
  watch.listen(say)
  // The workers' violations, from the first worker on: no worker starts before this.
  if (workerChannel !== undefined) return
  workerChannel = new BroadcastChannel(WORKER_POLICY_CHANNEL)
  workerChannel.addEventListener("message", (event: MessageEvent<unknown>) => {
    const violation = readWorkerViolation(event.data)
    if (violation !== undefined) watch.record(violation)
  })
}

/**
 * `report` with what the page's and the workers' policies blocked (`policy`): the count and
 * kinds of the violations nobody expected, the controls', how often Tauri gave up its `ipc:`
 * protocol, and the workers started (the app adds whether each one's script was served with
 * the workers' policy). Without the watch the count is missing, which the runner fails as well.
 */
export function withPolicy(report: Record<string, unknown>): Record<string, unknown> {
  const watch = window.gitoolPolicyWatch
  if (watch === undefined) return { ...report, policy: { watching: false } }
  const unexpected = watch.seen.filter((violation) => !isExpected(violation))
  const kinds = new Map<string, PolicyViolation & { count: number }>()
  for (const violation of unexpected) {
    const key = `${violation.directive}\n${violation.effective}\n${violation.blocked}\n${violation.worker ?? ""}`
    const kind = kinds.get(key) ?? { ...violation, count: 0 }
    kind.count += 1
    kinds.set(key, kind)
  }
  return {
    ...report,
    policy: {
      violations: unexpected.length,
      details: [...kinds.values()].slice(0, MOST_LISTED),
      expected: watch.seen.length - unexpected.length,
      ipcFallbacks: watch.ipcFallbacks,
      workers: startedWorkers(),
      ...(workerEvents === undefined ? {} : { workerEvents }),
    },
  }
}

/** Resolves with how an image not in the document ended: loaded, failed, or neither in time. */
function settle(image: HTMLImageElement): Promise<"load" | "error" | "timeout"> {
  return new Promise((done) => {
    const timer = setTimeout(() => done("timeout"), CONTROL_WAIT_MS)
    const end = (outcome: "load" | "error") => () => {
      clearTimeout(timer)
      done(outcome)
    }
    image.addEventListener("load", end("load"), { once: true })
    image.addEventListener("error", end("error"), { once: true })
  })
}

const loadedBefore = (needle: string) =>
  performance.getEntriesByType("resource").some((entry) => entry.name.includes(needle))

/**
 * Proves the watch works: an image that is never put in the document asks for the control's
 * address, which the policy does not allow, and an image of the app's own asks for a file it
 * does. The first must be refused with a violation the watch records (and that is not counted
 * against the run), the second must load. Resource timing must have no entry for the refused
 * one; whether WebKit keeps entries for the app's own `tauri:` files at all is reported, as
 * that decides how much the missing entry says. Cleans up after itself: the images lose their
 * addresses and the listeners go. Then the same for the workers' policy (`workerControl`).
 */
export async function policyControl(): Promise<{
  checks: Record<string, boolean>
  facts: Record<string, unknown>
}> {
  const watch = window.gitoolPolicyWatch
  if (watch === undefined) return { checks: { policyWatchPresent: false }, facts: {} }
  const token = String(Math.random()).slice(2)
  const during: Array<PolicyViolation> = []
  const stopListening = watch.listen((violation) => during.push(violation))
  // Read directly off the event: whether the browser enforced the policy (blocked the load)
  // rather than only reporting it.
  let enforced: boolean | undefined
  const onEvent = (event: SecurityPolicyViolationEvent) => {
    if (event.blockedURI.startsWith(CONTROL_ORIGIN)) enforced = event.disposition === "enforce"
  }
  document.addEventListener("securitypolicyviolation", onEvent, true)

  const refused = new Image()
  const refusedEnd = settle(refused)
  refused.src = `${CONTROL_ORIGIN}/${token}.png`
  const refusedOutcome = await refusedEnd
  // The event may come a task after the image's error.
  const deadline = performance.now() + CONTROL_WAIT_MS
  while (!during.some((violation) => violation.blocked === CONTROL_ORIGIN)) {
    if (performance.now() > deadline) break
    await new Promise((resolve) => setTimeout(resolve, 20))
  }

  const allowed = new Image()
  const allowedEnd = settle(allowed)
  allowed.src = `${iconUrl("document")}?policy-control=${token}`
  const allowedOutcome = await allowedEnd

  const mine = during.filter(
    (violation) => violation.blocked === CONTROL_ORIGIN && violation.effective === "img-src"
  )
  for (const violation of mine) expected.add(violation)
  const others = during.filter((violation) => !mine.includes(violation))

  stopListening()
  document.removeEventListener("securitypolicyviolation", onEvent, true)
  refused.removeAttribute("src")
  allowed.removeAttribute("src")
  const stillCounted = watch.seen.some(
    (violation) => violation.blocked === CONTROL_ORIGIN && !expected.has(violation)
  )

  const checks = {
    policyWatchPresent: true,
    controlRecordedOnce: mine.length === 1,
    controlEnforced: enforced === true,
    controlImageRefused: refusedOutcome === "error",
    controlNoResourceEntry: !loadedBefore(CONTROL_ORIGIN.slice("https://".length)),
    controlNotCounted: !stillCounted,
    ownImageLoads: allowedOutcome === "load",
    controlCleanedUp: !refused.hasAttribute("src") && !allowed.hasAttribute("src"),
  }
  const facts = {
    recorded: mine,
    otherViolationsMeanwhile: others.length,
    refused: refusedOutcome,
    allowed: allowedOutcome,
    resourceTimingSeesOwnFiles: loadedBefore(`policy-control=${token}`),
  }
  const workers = await workerControl(watch, token)
  return {
    checks: { ...checks, ...workers.checks },
    facts: { ...facts, worker: workers.facts },
  }
}

/**
 * The workers' control: starts the control worker (policy-worker.ts), which tries what the
 * workers' policy must refuse and what it must allow, and judges its answer together with the
 * violations it told the page on the workers' channel (`judgeWorkerControl`). Those are the
 * control's own and never counted (`isExpected`). Whether its script was served with the
 * workers' policy is judged by the runner, as for every worker (it is among `workers`). The
 * page's own watch must hear nothing meanwhile: a worker's violations are fired at the worker.
 * The control's probe (worker-control.ts) must reach the page whatever the engine does; whether
 * the engine fired any real violation at the worker goes into the reports that follow
 * (`workerEvents`).
 */
async function workerControl(
  watch: PolicyWatch,
  token: string
): Promise<{ checks: Record<string, boolean>; facts: Record<string, unknown> }> {
  const told: Array<PolicyViolation> = []
  const atThePage: Array<PolicyViolation> = []
  const stopListening = watch.listen((violation) => {
    if (violation.worker === CONTROL_WORKER) told.push(violation)
    else atThePage.push(violation)
  })
  const worker = startWorker(PolicyWorkerUrl, CONTROL_WORKER)
  let failed: string | undefined
  const answer = await new Promise<WorkerControlAnswer | undefined>((done) => {
    const timer = setTimeout(() => {
      failed = "no answer in time"
      done(undefined)
    }, CONTROL_WAIT_MS)
    worker.addEventListener("message", (event: MessageEvent<unknown>) => {
      clearTimeout(timer)
      const read = readWorkerControlAnswer(event.data)
      if (read === undefined) failed = "an answer of the wrong shape"
      done(read)
    })
    worker.addEventListener("error", (event) => {
      clearTimeout(timer)
      failed = `the worker failed: ${event.message || "(no message)"}`
      done(undefined)
    })
    // oxlint-disable-next-line unicorn/require-post-message-target-origin -- a worker's postMessage has no target origin
    worker.postMessage({ origin: CONTROL_ORIGIN, token })
  })
  // The channel's messages may come after the answer: one for each violation heard, and the
  // probe's.
  const coming = answer === undefined ? 0 : answer.heard.length + (answer.probe.heard ? 1 : 0)
  const deadline = performance.now() + CONTROL_WAIT_MS
  while (told.length < coming && performance.now() < deadline)
    await new Promise((resolve) => setTimeout(resolve, 20))
  worker.terminate()
  stopListening()
  if (answer !== undefined) workerEvents = workerViolationsSeen(answer) ? "fired" : "none fired"
  return {
    checks: {
      ...judgeWorkerControl(answer, told, CONTROL_ORIGIN),
      workerViolationsStayInTheWorker: atThePage.length === 0,
    },
    facts: {
      answer,
      failed,
      told: told.map(({ blocked, effective }) => ({ blocked, effective })),
      atThePage: atThePage.length,
    },
  }
}
