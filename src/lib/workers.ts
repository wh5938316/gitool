// Every worker of the app's own starts here, by name, from a script of the app's own (a Vite
// `?worker&url` import). The name is what a violation in it is reported under
// (worker-policy-watch.ts); the self-tests' reports list the workers started, and the app says
// whether each one's script was served with the workers' content security policy
// (src-tauri/src/worker_policy.rs, judged in bench/launch.mjs).

/** The app's workers: the diff highlighter's pool, the commit message reader, the self-tests' control. */
export type WorkerName = "highlight" | "message" | "policy-control"

/** A worker started so far: its name and its script's path. */
export interface StartedWorker {
  readonly name: WorkerName
  readonly path: string
}

const started = new Map<string, StartedWorker>()

/** Starts the module worker at `url` (a script of the app's own) as `name`. */
export function startWorker(url: string, name: WorkerName): Worker {
  const path = new URL(url, globalThis.location.href).pathname
  if (!started.has(path)) started.set(path, { name, path })
  return new Worker(url, { type: "module", name })
}

/** The workers started so far, one per script, in the order they first started. */
export function startedWorkers(): ReadonlyArray<StartedWorker> {
  return [...started.values()]
}
