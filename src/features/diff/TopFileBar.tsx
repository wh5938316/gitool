import type { CodeViewDiffItem, FileDiffMetadata } from "@pierre/diffs"
import { FileDiff, type FileDiffProps } from "@pierre/diffs/react"
import { memo, useCallback } from "react"

import { FileHeaderNote } from "@/features/diff/FileHeaderNote"
import { FILE_HEADER_HEIGHT } from "@/features/diff/options"
import type { DiffSession } from "@/features/diff/session"
import { useStore } from "@/features/diff/store"

/**
 * The name of the file the top of the diff is in, in a bar fixed over the top of the view. The
 * viewer's own headers do not stick (see `NO_STICKY_HEADERS_CSS` in `DiffView`): one that sticks
 * is drawn with its file, and it was missing or out of place whenever scrolling outran the
 * viewer's drawing (the owner saw both). This bar is not drawn by the viewer, so it is always
 * there and in place; which file it names follows the scroll position (`DiffSession.topItem`).
 *
 * It is the viewer's own header: the viewer's single-file component given the file with no
 * lines (`headerOnly`), so its look (icon, name, the note on the right) is the header's, drawn
 * by the same styles. A file's own header reaches the top just as the bar takes its name, and
 * sits exactly under it. A copy for the eye only: hidden from screen readers, which read the
 * files' own headers.
 */

const headerOnlyFiles = new WeakMap<FileDiffMetadata, FileDiffMetadata>()

/** A file with its header's facts and no lines: the viewer then draws its header alone. */
export function headerOnly(fileDiff: FileDiffMetadata): FileDiffMetadata {
  const known = headerOnlyFiles.get(fileDiff)
  if (known !== undefined) return known
  const header: FileDiffMetadata = {
    ...fileDiff,
    hunks: [],
    additionLines: [],
    deletionLines: [],
    additionCharacterCount: 0,
    deletionCharacterCount: 0,
    splitLineCount: 0,
    unifiedLineCount: 0,
  }
  headerOnlyFiles.set(fileDiff, header)
  return header
}

/** The bar's header: memoized on the file, so a scroll inside one file draws nothing again. */
const BarHeader = memo(function BarHeader({
  session,
  item,
  options,
}: {
  session: DiffSession
  item: CodeViewDiffItem
  options: FileDiffProps<undefined, undefined>["options"]
}) {
  const note = useCallback(() => <FileHeaderNote session={session} item={item} />, [session, item])
  return (
    <FileDiff fileDiff={headerOnly(item.fileDiff)} options={options} renderHeaderMetadata={note} />
  )
})

export function TopFileBar({
  session,
  options,
}: {
  session: DiffSession
  options: FileDiffProps<undefined, undefined>["options"]
}) {
  const itemId = useStore(session.topItem)
  const item = itemId === undefined ? undefined : session.diffItem(itemId)
  if (item === undefined) return null
  return (
    <div
      aria-hidden
      data-diff-top-bar={itemId}
      className="overflow-hidden bg-card"
      style={{ height: FILE_HEADER_HEIGHT }}
    >
      <BarHeader session={session} item={item} options={options} />
    </div>
  )
}
