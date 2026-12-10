// Self-test only: src-tauri/src/selftest.rs puts this into the page as an initialization script,
// which WebKit runs before the document is parsed and outside the page's content security
// policy. It keeps every violation of that policy the page sees, from its first moment, for the
// self-test's report (src/bench/policy.ts), and counts Tauri's warning that it gave up its custom
// protocol for postMessage (which it does for good, on the first call that fails, before the
// page's own code can watch anything).
//
// Of a violation only where the blocked thing came from (a scheme and host, or the keyword the
// browser gives instead, such as `inline`, `eval` or `wasm-eval`) and which directive refused it
// are kept: never the address itself, the sample of code the event carries or anything else of
// the page.
;(() => {
  /** The blocked URI as its origin, or the browser's keyword for what was blocked. */
  const origin = (uri) => {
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
  const name = (directive) =>
    typeof directive === "string" ? (directive.trim().split(/\s+/)[0] ?? "") : ""

  const seen = []
  const listeners = new Set()
  const keep = (entry) => {
    seen.push(entry)
    for (const listener of listeners) listener(entry)
    return entry
  }
  const watch = {
    seen,
    ipcFallbacks: 0,
    listen(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    // A violation in one of the app's workers, which is fired at the worker and told on the
    // workers' channel (src/lib/worker-policy-watch.ts, heard in src/bench/policy.ts): kept
    // here with the page's own, under the worker's name, already cut down to the same fields.
    record(violation) {
      return keep(
        Object.freeze({
          blocked: String(violation.blocked),
          directive: String(violation.directive),
          effective: String(violation.effective),
          worker: String(violation.worker),
        })
      )
    },
  }
  Object.defineProperty(window, "gitoolPolicyWatch", { value: watch })

  // On the document, capturing: a violation is fired at the element that caused it (inside a
  // shadow root too, the event is composed) or, for one not in the document, at the document.
  document.addEventListener(
    "securitypolicyviolation",
    (event) => {
      keep(
        Object.freeze({
          blocked: origin(event.blockedURI),
          directive: name(event.violatedDirective),
          effective: name(event.effectiveDirective),
        })
      )
    },
    true
  )

  // Tauri's own words when its fetch to the `ipc:` protocol fails (ipc-protocol.js in the tauri
  // crate); it uses postMessage from then on. Only counted.
  const warn = console.warn
  console.warn = function (...parts) {
    if (typeof parts[0] === "string" && parts[0].startsWith("IPC custom protocol failed"))
      watch.ipcFallbacks += 1
    return Reflect.apply(warn, this, parts)
  }
})()
