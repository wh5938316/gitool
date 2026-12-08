import type { ChangeTypes, CodeViewItem, FileDiffMetadata } from "@pierre/diffs"
import type { TFunction } from "i18next"
import { useTranslation } from "react-i18next"

import { Button } from "@/components/ui/button"
import { formatBytes, formatCount } from "@/features/diff/format"
import { isPlaceholder } from "@/features/diff/placeholder"
import type { DiffSession } from "@/features/diff/session"
import { type FileEntry, entryFor } from "@/features/diff/state"
import { useStoreSelector } from "@/features/diff/store"

// Keys, read in the interface's language when drawn.
const NO_HUNKS = {
  new: "diff.note.emptyAdded",
  deleted: "diff.note.emptyDeleted",
  "rename-pure": "diff.note.renamedOnly",
  "rename-changed": "diff.note.noContentChanges",
  change: "diff.note.noContentChanges",
} as const satisfies Record<ChangeTypes, string>

/** What a file whose patch has no hunks is about. */
function describeMetadata(fileDiff: FileDiffMetadata, t: TFunction): string {
  if (fileDiff.prevMode !== undefined && fileDiff.mode !== undefined)
    return t("diff.note.mode", { old: fileDiff.prevMode, now: fileDiff.mode })
  return t(NO_HUNKS[fileDiff.type])
}

function Note({ kind, children }: { kind: string; children: React.ReactNode }) {
  return (
    <span data-diff-note={kind} className="text-xs text-muted-foreground">
      {children}
    </span>
  )
}

function tooLargeText(
  patchBytes: number | undefined,
  limit: number | undefined,
  t: TFunction
): string {
  if (patchBytes !== undefined && limit !== undefined)
    return t("diff.note.overLimitSized", {
      size: formatBytes(patchBytes),
      limit: formatBytes(limit),
    })
  if (patchBytes !== undefined)
    return t("diff.note.notLoadedSized", { size: formatBytes(patchBytes) })
  return limit === undefined
    ? t("diff.note.notLoaded")
    : t("diff.note.overLimit", { limit: formatBytes(limit) })
}

function TooLarge({ session, entry }: { session: DiffSession; entry: FileEntry }) {
  const { t } = useTranslation()
  const limit = session.maxFileBytes
  const { fullLoad } = entry
  const load = () => {
    void session.loadFull(entry.path)
  }
  return (
    <span data-diff-note="tooLarge" className="flex items-center gap-2 text-xs">
      <span className="text-muted-foreground">{tooLargeText(entry.patchBytes, limit, t)}</span>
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
          ? t("diff.note.loading")
          : fullLoad.state === "failed"
            ? t("diff.note.retry")
            : t("diff.note.load")}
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
  const { t } = useTranslation()
  const path = session.pathOf(item.id)
  const entry = useStoreSelector(session.state, (state) =>
    path === undefined ? undefined : entryFor(state, path)
  )
  if (item.type !== "diff" || entry === undefined) return null
  const { fileDiff } = item
  // A stand-in line says what the file is, under the header: said once, there.
  if (isPlaceholder(fileDiff)) return null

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
  if (entry.kind === "binary") return <Note kind="binary">{t("diff.note.binary")}</Note>
  if (entry.kind === "tooLarge") return <TooLarge session={session} entry={entry} />
  if (entry.kind === "unmerged") return <Note kind="unmerged">{t("diff.note.conflict")}</Note>
  return <Note kind="metadata">{describeMetadata(fileDiff, t)}</Note>
}
