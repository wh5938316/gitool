import { WorkerPoolContextProvider } from "@pierre/diffs/react"
import type { ReactNode } from "react"

import { HIGHLIGHTER_OPTIONS, POOL_OPTIONS } from "@/features/diff/worker-pool"

/**
 * Syntax highlighting for diff views: the `highlights` backend in a pool of web
 * workers. The pool starts when the first provider mounts and stops when the last
 * one unmounts; mounting one higher up keeps the workers warm between views.
 */
export function DiffHighlightProvider({ children }: { children: ReactNode }) {
  return (
    <WorkerPoolContextProvider poolOptions={POOL_OPTIONS} highlighterOptions={HIGHLIGHTER_OPTIONS}>
      {children}
    </WorkerPoolContextProvider>
  )
}
