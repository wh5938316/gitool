// Imported only dynamically, by the control worker (policy-worker.ts): Vite builds it as a
// chunk of its own, the way the highlighter's language grammars and themes are, and the
// control proves such a chunk loads under the workers' policy. Imports nothing, so the chunk
// stands alone; the worker compares this with `CHUNK_MARK` (worker-control.ts).
export const MARK: string = "policy-worker-chunk"
