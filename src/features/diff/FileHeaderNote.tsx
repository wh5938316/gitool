import type { ChangeTypes, CodeViewItem, FileDiffMetadata } from "@pierre/diffs"

import { Button } from "@/components/ui/button"
import { formatBytes, formatCount } from "@/features/diff/format"
import type { DiffSession } from "@/features/diff/session"
import { type FileEntry, entryFor } from "@/features/diff/state"
import { useStoreSelector } from "@/features/diff/store"

const NO_HUNKS: Record<ChangeTypes, string> = {
  new: "Empty file added",
  deleted: "Empty file deleted",
  "rename-pure": "Renamed, contents unchanged",
  "rename-changed": "No content changes",
  change: "No content changes",
}

/** What a file whose patch has no hunks is about. */
function describeMetadata(fileDiff: FileDiffMetadata): string {
  if (fileDiff.prevMode !== undefined && fileDiff.mode !== undefined)
    return `Mode ${fileDiff.prevMode} → ${fileDiff.mode}`
  return NO_HUNKS[fileDiff.type]
}

function Note({ kind, children }: { kind: string; children: React.ReactNode }) {
  return (
    <span data-diff-note={kind} className="text-xs text-muted-foreground">
      {children}
    </span>
  )
}

function tooLargeText(patchBytes: number | undefined, limit: number | undefined): string {
  if (patchBytes !== undefined && limit !== undefined)
    return `${formatBytes(patchBytes)} diff, over the ${formatBytes(limit)} limit; not loaded`
  if (patchBytes !== undefined) return `${formatBytes(patchBytes)} diff, not loaded`
  return limit === undefined ? "Not loaded" : `Diff over ${formatBytes(limit)}, not loaded`
}

function TooLarge({ session, entry }: { session: DiffSession; entry: FileEntry }) {
  const limit = session.maxFileBytes
  const { fullLoad } = entry
  const load = () => {
    void session.loadFull(entry.path)
  }
  return (
    <span data-diff-note="tooLarge" className="flex items-center gap-2 text-xs">
      <span className="text-muted-foreground">{tooLargeText(entry.patchBytes, limit)}</span>
      {fullLoad.state === "failed" && (
        <span className="max-w-80 truncate text-destructive" title={fullLoad.message}>
          {fullLoad.message}
        </span>
      )}
      <Button
        type="button"
        size="xs"
        variant="outline"
        data-diff-load-full={entry.path}
        disabled={fullLoad.state === "loading"}
        onClick={load}
      >
        {fullLoad.state === "loading"
          ? "Loading…"
          : fullLoad.state === "failed"
            ? "Retry"
            : "Load diff"}
      </Button>
    </span>
  )
}

/**
 * The right-hand side of a file's header in the diff: line counts, or what the file
 * is when there are none to show, and the control that loads a file that was over the
 * size limit. Replaces the viewer's own counts, which read "-0 +0" for such files.
 */
export function FileHeaderNote({
  session,
  item,
}: {
  session: DiffSession
  item: CodeViewItem<undefined>
}) {
  const path = session.pathOf(item.id)
  const entry = useStoreSelector(session.state, (state) =>
    path === undefined ? undefined : entryFor(state, path)
  )
  if (item.type !== "diff" || entry === undefined) return null
  const { fileDiff } = item

  if (fileDiff.hunks.length > 0) {
    let added = 0
    let removed = 0
    for (const hunk of fileDiff.hunks) {
      added += hunk.additionLines
      removed += hunk.deletionLines
    }
    return (
      <span data-diff-note="text" className="flex gap-[1ch] font-mono text-xs">
        {removed > 0 && (
          <span className="text-(--diffs-deletion-base)">−{formatCount(removed)}</span>
        )}
        {added > 0 && <span className="text-(--diffs-addition-base)">+{formatCount(added)}</span>}
      </span>
    )
  }
  if (entry.kind === "binary") return <Note kind="binary">Binary file</Note>
  if (entry.kind === "tooLarge") return <TooLarge session={session} entry={entry} />
  if (entry.kind === "unmerged") return <Note kind="unmerged">Merge conflict, not shown</Note>
  return <Note kind="metadata">{describeMetadata(fileDiff)}</Note>
}
