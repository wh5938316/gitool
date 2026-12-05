import { CodeView, DiffHunksRenderer, VirtualizedFileDiff } from "@pierre/diffs"
import { WorkerPoolManager } from "@pierre/diffs/worker"

/** One slow call: which method, how long, and when (ms since profiling started). */
type SlowCall = { method: string; ms: number; atMs: number }

/** Calls shorter than this are not recorded. */
const SLOW_CALL_MS = 25
const KEEP_CALLS = 40

type AnyFunction = (this: unknown, ...args: Array<unknown>) => unknown

function parentOf(proto: object): object | null {
  const parent: unknown = Object.getPrototypeOf(proto)
  return typeof parent === "object" ? parent : null
}

/**
 * Diagnostic only, for the benchmark's `profile` option: wraps every method of the
 * viewer's main classes to find which call owns a long frame. Nested calls are timed
 * too, so a slow method shows up together with the slow methods it called.
 */
export function profileViewerMethods(): {
  startedAt: number
  slowCalls: () => Array<SlowCall>
  stop: () => void
} {
  const started = performance.now()
  const calls: Array<SlowCall> = []
  const restore: Array<() => void> = []
  const classes: Record<string, { prototype: object }> = {
    CodeView,
    VirtualizedFileDiff,
    DiffHunksRenderer,
    WorkerPoolManager,
  }
  for (const [className, type] of Object.entries(classes)) {
    // Walk up to the base classes too (VirtualizedFileDiff extends FileDiff).
    for (
      let proto: object | null = type.prototype;
      proto !== null && proto !== Object.prototype;
      proto = parentOf(proto)
    ) {
      const owner = proto
      for (const name of Object.getOwnPropertyNames(owner)) {
        const descriptor = Object.getOwnPropertyDescriptor(owner, name)
        const original: unknown = descriptor?.value
        if (name === "constructor" || typeof original !== "function" || !descriptor?.writable)
          continue
        const label = `${className}.${name}`
        const wrapped: AnyFunction = function (this: unknown, ...args) {
          const t = performance.now()
          try {
            const result: unknown = Reflect.apply(original, this, args)
            return result
          } finally {
            const ms = performance.now() - t
            if (ms >= SLOW_CALL_MS)
              calls.push({ method: label, ms: Math.round(ms), atMs: Math.round(t - started) })
          }
        }
        Object.defineProperty(owner, name, { ...descriptor, value: wrapped })
        restore.push(() => {
          Object.defineProperty(owner, name, descriptor)
        })
      }
    }
  }
  return {
    startedAt: started,
    slowCalls: () => calls.toSorted((a, b) => b.ms - a.ms).slice(0, KEEP_CALLS),
    stop: () => {
      for (const undo of restore.toReversed()) undo()
    },
  }
}
