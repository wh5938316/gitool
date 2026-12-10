import { createFileRoute } from "@tanstack/react-router"
import { useCallback, useEffect, useRef, useState } from "react"

import {
  type BenchControls,
  type DiffBenchArgs,
  parseDiffBenchArgs,
  runDiffBench,
} from "@/bench/diff-bench"
import { CodeViewSurface, type DiffSurface } from "@/bench/diff-surfaces"
import { runDiffViewCheck } from "@/bench/diff-view-check"
import { withPolicy } from "@/bench/policy"
import { useDocumentColorScheme } from "@/features/diff/color-scheme"
import { DiffView } from "@/features/diff/DiffView"
import { DiffHighlightProvider } from "@/features/diff/highlight"
import type { DiffViewHandle } from "@/features/diff/session"
import { onWorkerError } from "@/features/diff/worker-pool"
import { backend } from "@/lib/backend"

export const Route = createFileRoute("/bench/diff")({
  validateSearch: parseDiffBenchArgs,
  component: DiffBenchPage,
})

/** A promise and the function that settles it. */
const noop = () => {}

function later<T>() {
  let resolve: (value: T) => void = noop
  const promise = new Promise<T>((settle) => {
    resolve = settle
  })
  return { promise, resolve }
}

// React may mount the page twice (StrictMode); the run must still happen once per load.
let started = false

function start(args: DiffBenchArgs, controls: BenchControls) {
  if (started) return
  started = true
  // A worker that fails would otherwise only say so in a console nobody is watching,
  // while the page quietly stays plain text and scrolls beautifully.
  onWorkerError((message) => {
    void backend.selftestLog(`highlight worker error: ${message}`)
  })
  const run = args.task === "check" ? runDiffViewCheck : runDiffBench
  void run(controls, args)
    .catch((error: unknown) => ({ check: `diff-${args.task}`, error: String(error) }))
    .then(async (report) => {
      // oxlint-disable-next-line no-console -- the result of a manual run is read here
      console.log(JSON.stringify(report, null, 2))
      if (args.exit) await backend.selftestReport(withPolicy(report))
    })
}

type Mounted = { repo: string; maxFileBytes: number | null | undefined }

function DiffBenchPage() {
  const args = Route.useSearch()
  const colorScheme = useDocumentColorScheme()
  const [mounted, setMounted] = useState<Mounted | undefined>()
  const handle = useRef(later<DiffViewHandle>())
  const [surface] = useState(() => later<DiffSurface>())

  const onHandle = useCallback((view: DiffViewHandle | null) => {
    if (view !== null) handle.current.resolve(view)
  }, [])

  useEffect(() => {
    let shown: Mounted | undefined
    start(args, {
      mountView: (repo, maxFileBytes) => {
        // The same source again would not remount the view, so its handle would never come.
        if (shown?.repo === repo && shown.maxFileBytes === maxFileBytes)
          return Promise.reject(
            new Error(`the view already shows ${repo}; it is not mounted again on the same source`)
          )
        shown = { repo, maxFileBytes }
        handle.current = later()
        setMounted(shown)
        return handle.current.promise
      },
      surface: () => surface.promise,
    })
  }, [args, surface])

  return (
    <div className="flex min-h-0 flex-1">
      {args.target === "scaffolding" ? (
        <div className="min-h-0 flex-1">
          <DiffHighlightProvider>
            <CodeViewSurface onReady={surface.resolve} />
          </DiffHighlightProvider>
        </div>
      ) : (
        mounted !== undefined && (
          // No key: mounting another repo changes `source`, which is the path under test.
          <DiffView
            ref={onHandle}
            source={{ kind: "worktree", repo: mounted.repo }}
            maxFileBytes={mounted.maxFileBytes}
            colorScheme={colorScheme}
            className="flex-1"
          />
        )
      )}
    </div>
  )
}
