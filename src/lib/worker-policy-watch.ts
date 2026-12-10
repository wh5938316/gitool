import { WORKER_POLICY_CHANNEL, describeViolation } from "@/lib/policy-violation"

// Imported first by every worker of the app's own (highlight-worker.ts, message-worker.ts, the
// self-tests' control), so that it listens before any other module of the worker runs: tells
// each content security policy violation in the worker on a channel the page listens to in
// self-tests (src/bench/policy.ts), where it is counted like the page's own. A violation in a
// worker is fired at the worker, not at the page. The WebKit of macOS 27.2 was seen to fire
// none at a worker at all, though it refuses what the policy refuses (`ping`, 2026-12-09); this
// is for an engine that does, and `ping`'s control proves the way to the page with an event of
// its own (src/bench/worker-control.ts).
//
// A channel of its own, not the worker's postMessage: the highlighter's pool throws on a
// message it does not know, and the Markdown reader takes any answer it does not know as a
// failure. Nobody listens outside self-tests; the channel is only opened at the first
// violation, which a launch should never see.

let channel: BroadcastChannel | undefined

globalThis.addEventListener("securitypolicyviolation", (event) => {
  channel ??= new BroadcastChannel(WORKER_POLICY_CHANNEL)
  // The name the worker was started with (workers.ts); read off the global, which is typed as
  // a window's here.
  const name: unknown = Reflect.get(globalThis, "name")
  // oxlint-disable-next-line unicorn/require-post-message-target-origin -- a BroadcastChannel has no target origin
  channel.postMessage(describeViolation(typeof name === "string" ? name : "", event))
})
