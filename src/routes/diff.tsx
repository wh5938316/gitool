import { createFileRoute } from "@tanstack/react-router"
import { useRef } from "react"

import { Button } from "@/components/ui/button"
import { useDocumentColorScheme } from "@/features/diff/color-scheme"
import { DiffView } from "@/features/diff/DiffView"
import type { DiffViewHandle } from "@/features/diff/session"
import { PathLabel } from "@/features/paths/PathLabel"

/** `/diff?repo=/abs/path`: the unstaged changes of one checkout, for looking at by hand. */
export const Route = createFileRoute("/diff")({
  validateSearch: (search: Record<string, unknown>) => ({
    repo: typeof search["repo"] === "string" ? search["repo"] : "",
  }),
  component: DiffPage,
})

function DiffPage() {
  const { repo } = Route.useSearch()
  const colorScheme = useDocumentColorScheme()
  const view = useRef<DiffViewHandle>(null)

  if (repo === "")
    return (
      <main className="flex flex-1 items-center justify-center text-sm text-muted-foreground">
        Open /diff?repo=/absolute/path/to/a/checkout
      </main>
    )
  return (
    <main className="flex min-h-0 flex-1 flex-col">
      <header className="flex h-[46px] shrink-0 items-center gap-3 border-b border-line px-4 text-xs">
        {/* A page for looking at a checkout by hand: its folder short, the path on hover. */}
        <PathLabel path={repo} className="min-w-0 font-medium text-fg" />
        <Button
          type="button"
          variant="outline"
          className="ml-auto"
          onClick={() => {
            void view.current?.reload()
          }}
        >
          Reload
        </Button>
      </header>
      <DiffView
        ref={view}
        source={{ kind: "worktree", repo }}
        colorScheme={colorScheme}
        className="flex-1"
      />
    </main>
  )
}
