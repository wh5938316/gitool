import type { CodeViewItem, FileDiffMetadata } from "@pierre/diffs"
import { CodeView, type CodeViewHandle } from "@pierre/diffs/react"
import { useRef } from "react"

import { DIFF_THEME } from "@/features/diff/options"

/**
 * The benchmark's original scaffolding: a bare CodeView fed by the benchmark's own
 * loader. Kept only as a control, so that every run of the production view can be
 * compared with it on the same machine in the same session.
 */
export type DiffSurface = {
  scroller: HTMLElement
  /** Adds files after the ones already shown. */
  append: (files: ReadonlyArray<FileDiffMetadata>) => void
  /** Scrolls so that the file at `index` (in the order appended) is at the top. */
  jumpTo: (index: number) => void
}

const itemId = (index: number) => `file-${index}`

const SCROLLER_STYLE = { height: "100%", overflow: "auto" } as const
const OPTIONS = {
  diffStyle: "unified",
  stickyHeaders: true,
  preferredHighlighter: "highlights",
  theme: DIFF_THEME,
} as const

export function CodeViewSurface({ onReady }: { onReady: (surface: DiffSurface) => void }) {
  const handle = useRef<CodeViewHandle<undefined, undefined> | null>(null)
  const count = useRef(0)

  return (
    <CodeView
      ref={handle}
      initialItems={[]}
      style={SCROLLER_STYLE}
      options={OPTIONS}
      containerRef={(scroller) => {
        if (scroller === null) return
        onReady({
          scroller,
          append: (files) => {
            const items: Array<CodeViewItem<undefined>> = files.map((fileDiff) => {
              const id = itemId(count.current)
              count.current += 1
              return { type: "diff", id, fileDiff }
            })
            handle.current?.addItems(items)
          },
          jumpTo: (index) => {
            handle.current?.scrollTo({
              type: "item",
              id: itemId(index),
              align: "start",
              behavior: "instant",
            })
          },
        })
      }}
    />
  )
}
