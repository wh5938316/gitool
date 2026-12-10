import { iconUrl } from "@/features/diff/file-icons"
import { backend } from "@/lib/backend"

// The page's content security policy (src-tauri/tauri.conf.json, `app.security.csp`) as the
// self-tests see it. Every violation is kept from the page's first moment by a script the app
// puts in only in self-test mode (src-tauri/src/selftest-csp.js); here they are logged and
// counted into every report, and bench/launch.mjs fails a launch that saw any.

/** What selftest-csp.js keeps of one violation; nothing of the page or the full address. */
export interface PolicyViolation {
  /** Where the blocked thing came from: `scheme://host`, or the browser's keyword for it. */
  readonly blocked: string
  readonly directive: string
  readonly effective: string
}

interface PolicyWatch {
  readonly seen: ReadonlyArray<PolicyViolation>
  readonly ipcFallbacks: number
  listen(listener: (violation: PolicyViolation) => void): () => void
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

/** The violations the control provoked on purpose: logged and reported, never counted. */
const expected = new Set<PolicyViolation>()

const describe = (violation: PolicyViolation) =>
  `${violation.effective || violation.directive} blocked ${violation.blocked}`

function say(violation: PolicyViolation) {
  const whose = violation.blocked === CONTROL_ORIGIN ? " (the control's, expected)" : ""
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
}

/**
 * `report` with what the page's policy blocked (`policy`): the count and kinds of the
 * violations nobody expected, the control's, and how often Tauri gave up its `ipc:` protocol.
 * Without the watch the count is missing, which the runner fails as well.
 */
export function withPolicy(report: Record<string, unknown>): Record<string, unknown> {
  const watch = window.gitoolPolicyWatch
  if (watch === undefined) return { ...report, policy: { watching: false } }
  const unexpected = watch.seen.filter((violation) => !expected.has(violation))
  const kinds = new Map<string, PolicyViolation & { count: number }>()
  for (const violation of unexpected) {
    const key = `${violation.directive}\n${violation.effective}\n${violation.blocked}`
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
 * addresses and the listeners go.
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
  return {
    checks,
    facts: {
      recorded: mine,
      otherViolationsMeanwhile: others.length,
      refused: refusedOutcome,
      allowed: allowedOutcome,
      resourceTimingSeesOwnFiles: loadedBefore(`policy-control=${token}`),
    },
  }
}
