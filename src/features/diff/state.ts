import type { ChangeTypes } from "@pierre/diffs"

import type { PatchFile, PatchFileKind } from "@/features/diff/patch"
import type { ChangedFile } from "@/lib/bindings/ChangedFile"
import type { ChangeStatus } from "@/lib/bindings/ChangeStatus"

/** Fetching the whole of a file that arrived cut to its header by the size limit. */
export type FullLoad =
  | { state: "idle" }
  | { state: "loading" }
  | { state: "loaded" }
  | { state: "failed"; message: string }

/** One row of the file list. */
export type FileEntry = {
  path: string
  previousPath: string | null
  status: ChangeStatus
  /**
   * What the patch holds for this file. "pending" until its patch arrives;
   * "unchanged" when the patch ended without it (the file changed back meanwhile).
   */
  kind: PatchFileKind | "pending" | "unchanged"
  added: number
  removed: number
  /** The diff item that shows this file, once its patch has arrived. */
  itemId: string | undefined
  fullLoad: FullLoad
  /**
   * How large the file's patch is, in bytes, when it arrived cut to its header by the
   * size limit. Known once the stream has finished.
   */
  patchBytes: number | undefined
}

export type DiffState = {
  phase: "loading" | "done" | "failed"
  /** git's own message when loading failed. */
  error: string | undefined
  /** Whether the list of changed files has arrived. */
  listed: boolean
  /** In git's order: the list's order, then files only the patch knew about. */
  files: ReadonlyArray<FileEntry>
  indexByPath: ReadonlyMap<string, number>
  /** Files that have an item in the diff. */
  shownFiles: number
  added: number
  removed: number
}

export const initialDiffState: DiffState = {
  phase: "loading",
  error: undefined,
  listed: false,
  files: [],
  indexByPath: new Map(),
  shownFiles: 0,
  added: 0,
  removed: 0,
}

const IDLE: FullLoad = { state: "idle" }

export function entryFor(state: DiffState, path: string): FileEntry | undefined {
  const index = state.indexByPath.get(path)
  return index === undefined ? undefined : state.files[index]
}

const STATUS_OF_CHANGE: Record<ChangeTypes, ChangeStatus> = {
  new: "added",
  deleted: "deleted",
  "rename-pure": "renamed",
  "rename-changed": "renamed",
  change: "modified",
}

/** A status for a file the list did not have, from what its patch says. */
function statusOf(file: PatchFile): ChangeStatus {
  return file.kind === "unmerged" ? "unmerged" : STATUS_OF_CHANGE[file.fileDiff.type]
}

/**
 * Takes in the list of changed files. It may arrive after some of the patch: the two
 * are requested together, so entries the patch already filled in are kept.
 */
export function filesListed(state: DiffState, listed: ReadonlyArray<ChangedFile>): DiffState {
  const files: Array<FileEntry> = []
  const indexByPath = new Map<string, number>()
  for (const changed of listed) {
    if (indexByPath.has(changed.path)) continue
    const known = entryFor(state, changed.path)
    files.push(
      known === undefined
        ? {
            path: changed.path,
            previousPath: changed.previousPath,
            status: changed.status,
            kind: "pending",
            added: 0,
            removed: 0,
            itemId: undefined,
            fullLoad: IDLE,
            patchBytes: undefined,
          }
        : { ...known, status: changed.status, previousPath: changed.previousPath }
    )
    indexByPath.set(changed.path, files.length - 1)
  }
  // Files the patch had and the list did not: the checkout changed in between.
  for (const entry of state.files) {
    if (indexByPath.has(entry.path)) continue
    files.push(entry)
    indexByPath.set(entry.path, files.length - 1)
  }
  return { ...state, listed: true, files, indexByPath }
}

/** Kinds by how much of the file the view can show, for a path with two sections. */
const KIND_RANK: Record<FileEntry["kind"], number> = {
  pending: 0,
  unchanged: 1,
  metadata: 2,
  unmerged: 3,
  binary: 4,
  tooLarge: 5,
  text: 6,
}

/** Takes in a batch of parsed files from the patch stream. */
export function patchArrived(state: DiffState, batch: ReadonlyArray<PatchFile>): DiffState {
  if (batch.length === 0) return state
  const files = [...state.files]
  const indexByPath = new Map(state.indexByPath)
  let { added, removed, shownFiles } = state
  for (const file of batch) {
    added += file.added
    removed += file.removed
    const index = indexByPath.get(file.path)
    const entry = index === undefined ? undefined : files[index]
    if (index === undefined || entry === undefined) {
      shownFiles += 1
      files.push({
        path: file.path,
        previousPath: file.previousPath ?? null,
        status: statusOf(file),
        kind: file.kind,
        added: file.added,
        removed: file.removed,
        itemId: file.id,
        fullLoad: IDLE,
        patchBytes: undefined,
      })
      indexByPath.set(file.path, files.length - 1)
    } else if (entry.itemId === undefined) {
      shownFiles += 1
      files[index] = {
        ...entry,
        kind: file.kind,
        added: file.added,
        removed: file.removed,
        itemId: file.id,
      }
    } else {
      // A second section for the same path (git prints a type change as a deletion
      // and an addition). The row adds both up and jumps to the first.
      files[index] = {
        ...entry,
        kind: KIND_RANK[file.kind] > KIND_RANK[entry.kind] ? file.kind : entry.kind,
        added: entry.added + file.added,
        removed: entry.removed + file.removed,
      }
    }
  }
  return { ...state, files, indexByPath, added, removed, shownFiles }
}

/** The whole patch has arrived. Every row ends in a state that is not "pending". */
export function streamFinished(state: DiffState): DiffState {
  const files = state.files.map((entry) =>
    entry.kind === "pending" ? { ...entry, kind: "unchanged" as const } : entry
  )
  return { ...state, phase: "done", files }
}

/** Records how large each file that arrived cut to its header is. */
export function sizesKnown(state: DiffState, sizes: ReadonlyMap<string, number>): DiffState {
  if (sizes.size === 0) return state
  const files = state.files.map((entry) => {
    const patchBytes = sizes.get(entry.path)
    return patchBytes === undefined ? entry : { ...entry, patchBytes }
  })
  return { ...state, files }
}

export function loadFailed(state: DiffState, message: string): DiffState {
  return { ...state, phase: "failed", error: message }
}

function updateEntry(
  state: DiffState,
  path: string,
  update: (entry: FileEntry) => FileEntry
): DiffState {
  const index = state.indexByPath.get(path)
  const entry = index === undefined ? undefined : state.files[index]
  if (index === undefined || entry === undefined) return state
  const files = [...state.files]
  const next = update(entry)
  files[index] = next
  return {
    ...state,
    files,
    added: state.added - entry.added + next.added,
    removed: state.removed - entry.removed + next.removed,
  }
}

export function fullLoadStarted(state: DiffState, path: string): DiffState {
  return updateEntry(state, path, (entry) => ({ ...entry, fullLoad: { state: "loading" } }))
}

/** The whole patch of a file that was over the size limit has arrived. */
export function fullLoadFinished(state: DiffState, path: string, file: PatchFile): DiffState {
  return updateEntry(state, path, (entry) => ({
    ...entry,
    kind: file.kind,
    added: file.added,
    removed: file.removed,
    fullLoad: { state: "loaded" },
  }))
}

export function fullLoadFailed(state: DiffState, path: string, message: string): DiffState {
  return updateEntry(state, path, (entry) => ({
    ...entry,
    fullLoad: { state: "failed", message },
  }))
}

/** Carries a row over from before a reload, when the reload found the file unchanged. */
export function entryKept(state: DiffState, previous: FileEntry): DiffState {
  return updateEntry(state, previous.path, (entry) => ({
    ...entry,
    kind: previous.kind,
    added: previous.added,
    removed: previous.removed,
    fullLoad: previous.fullLoad,
  }))
}
