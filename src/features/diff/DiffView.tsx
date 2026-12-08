import type { CodeViewItem } from "@pierre/diffs"
import { CodeView, type CodeViewReactOptions } from "@pierre/diffs/react"
import type * as React from "react"
import {
  type Ref,
  memo,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useState,
} from "react"

import { DiffStatus } from "@/features/diff/DiffStatus"
import { FileHeaderNote } from "@/features/diff/FileHeaderNote"
import { FileList } from "@/features/diff/FileList"
import { DEFAULT_MAX_FILE_BYTES, DIFF_THEME } from "@/features/diff/options"
import { DiffSession, type DiffViewHandle } from "@/features/diff/session"
import { type DiffSource, loaderFor, sourceKey } from "@/features/diff/source"
import { cn } from "@/lib/utils"

/**
 * What the Uncommitted diff adds to the view (features/staging): its own list beside the diff,
 * CSS for the ticks on the rows, and what a click on a line number does. Fixed for the view's
 * life: the viewer's options are made once from it, since new options would draw every item
 * again.
 */
export type DiffStaging = {
  /** Drawn instead of the plain file list. */
  renderFileList: (session: DiffSession) => React.ReactNode
  /** Joined to the viewer's own CSS inside its shadow root. */
  css: string
  /** A click on a line number (`onLineNumberClick`); without it a number does nothing. */
  onLineNumberClick?: NonNullable<CodeViewReactOptions<undefined, undefined>["onLineNumberClick"]>
  /** Told about the session once it exists; returns what to do when it goes. */
  attach: (session: DiffSession) => () => void
  /** Before a file's name in its header: the file's own tick. */
  renderHeaderPrefix?: (item: CodeViewItem<undefined>) => React.ReactNode
  /** Before the line counts at the right of a file's header: its permission change's tick. */
  renderHeaderMetadata?: (item: CodeViewItem<undefined>) => React.ReactNode
}

export type DiffViewProps = {
  source: DiffSource
  /** The Uncommitted diff's ticks and list; see `DiffStaging`. */
  staging?: DiffStaging
  /**
   * A file whose patch is larger than this many bytes arrives as its header, with a
   * button that loads the rest. `null` loads every file whole.
   */
  maxFileBytes?: number | null
  /** The app's resolved theme. Without it the diff follows the system setting. */
  colorScheme?: "light" | "dark"
  className?: string
  ref?: Ref<DiffViewHandle>
}

/**
 * The diff of one source: the changed files on the left, every file's diff in one
 * scrolling, line-virtualized view on the right. Everything it shows comes through
 * its props; changing `source` starts over with nothing carried across.
 */
export function DiffView({
  source,
  staging,
  maxFileBytes = DEFAULT_MAX_FILE_BYTES,
  colorScheme,
  className,
  ref,
}: DiffViewProps) {
  const limit = maxFileBytes ?? undefined
  // Highlighting workers come from the DiffHighlightProvider at the app's root, so they
  // stay warm from one view to the next.
  return (
    <DiffViewSession
      key={`${sourceKey(source)}|${limit ?? "none"}`}
      source={source}
      staging={staging}
      maxFileBytes={limit}
      colorScheme={colorScheme}
      className={className}
      ref={ref}
    />
  )
}

function DiffViewSession({
  source,
  staging,
  maxFileBytes,
  colorScheme,
  className,
  ref,
}: Omit<DiffViewProps, "maxFileBytes"> & { maxFileBytes: number | undefined }) {
  // Keyed by source and limit above, so both are fixed for this component's life.
  const [session] = useState(() => new DiffSession(loaderFor(source), maxFileBytes, source))
  useImperativeHandle(ref, () => session.handle, [session])
  useEffect(() => {
    session.start()
    return () => {
      session.dispose()
    }
  }, [session])
  // Staging is fixed for the view's life, as the viewer's options made from it are.
  const [fixedStaging] = useState(staging)
  useEffect(() => fixedStaging?.attach(session), [session, fixedStaging])

  return (
    <div className={cn("flex min-h-0 min-w-0 bg-card", className)}>
      {fixedStaging === undefined ? (
        <FileList session={session} />
      ) : (
        fixedStaging.renderFileList(session)
      )}
      <div className="relative min-w-0 flex-1">
        <DiffCode session={session} colorScheme={colorScheme} staging={fixedStaging} />
        <DiffStatus session={session} />
      </div>
    </div>
  )
}

const NO_ITEMS: ReadonlyArray<CodeViewItem<undefined>> = []
const SCROLLER_STYLE = { height: "100%", overflow: "auto" } as const
/**
 * Inside the viewer's shadow DOM (its last cascade layer, so it wins over the theme's own
 * values): the header shows our own counts (FileHeaderNote) in place of the viewer's, and
 * the diff sits on the app's card colour in both schemes (the dark theme's own is near
 * black) with headers in the app's font. Colours and fonts only; how it renders is as the
 * benchmark chose (docs/requirements.md).
 */
const VIEWER_CSS = `[data-deletions-count],[data-additions-count]{display:none}
:host{--diffs-light-bg:var(--mp-card);--diffs-dark-bg:var(--mp-card);--diffs-header-font-family:var(--mp-font)}`

/**
 * The diff itself. Rendered once: items arrive through the session's handle on the
 * viewer, so nothing that happens during loading re-renders this.
 */
const DiffCode = memo(function DiffCode({
  session,
  colorScheme,
  staging,
}: {
  session: DiffSession
  colorScheme: "light" | "dark" | undefined
  staging: DiffStaging | undefined
}) {
  const options = useMemo<CodeViewReactOptions<undefined, undefined>>(
    () => ({
      diffStyle: "unified",
      stickyHeaders: true,
      preferredHighlighter: "highlights",
      theme: DIFF_THEME,
      themeType: colorScheme ?? "system",
      unsafeCSS: staging === undefined ? VIEWER_CSS : `${VIEWER_CSS}\n${staging.css}`,
      ...(staging?.onLineNumberClick === undefined
        ? {}
        : { onLineNumberClick: staging.onLineNumberClick }),
    }),
    [colorScheme, staging]
  )
  const renderHeaderMetadata = useCallback(
    (item: CodeViewItem<undefined>) =>
      staging?.renderHeaderMetadata === undefined ? (
        <FileHeaderNote session={session} item={item} />
      ) : (
        <span className="flex items-center gap-3">
          {staging.renderHeaderMetadata(item)}
          <FileHeaderNote session={session} item={item} />
        </span>
      ),
    [session, staging]
  )
  return (
    <CodeView
      ref={session.codeView}
      containerRef={session.scroller}
      initialItems={NO_ITEMS}
      options={options}
      style={SCROLLER_STYLE}
      onScroll={session.onScroll}
      renderHeaderMetadata={renderHeaderMetadata}
      {...(staging?.renderHeaderPrefix === undefined
        ? {}
        : { renderHeaderPrefix: staging.renderHeaderPrefix })}
    />
  )
})
