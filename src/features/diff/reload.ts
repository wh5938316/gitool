import type { CodeViewDiffItem } from "@pierre/diffs"

import { type PatchFile, toDiffItem } from "@/features/diff/patch"

/** What the view remembers about an item it shows, to compare with a reload's result. */
export type ShownItem = {
  item: CodeViewDiffItem
  path: string
  /** The section's header; see `PatchFile.header`. */
  header: string
  /** The user fetched this file's whole patch after it arrived over the size limit. */
  loadedInFull: boolean
}

export type ReloadPlan = {
  /** What to show, in the new order. An unchanged file keeps its item object and version. */
  items: Array<CodeViewDiffItem>
  shown: Map<string, ShownItem>
  /** Files the user had loaded in full that are unchanged: their rows keep the full counts. */
  keptInFull: Array<string>
  /** Files the user had loaded in full that changed and came back cut to their header. */
  refetch: Array<string>
}

/**
 * Works out what a reload changes. CodeView only redraws an item whose `version` moved,
 * so unchanged files keep theirs and stay exactly as they were (highlighting included),
 * and changed ones get a higher version than before.
 */
export function planReload(
  previous: ReadonlyMap<string, ShownItem>,
  next: ReadonlyArray<PatchFile>
): ReloadPlan {
  const plan: ReloadPlan = { items: [], shown: new Map(), keptInFull: [], refetch: [] }
  for (const file of next) {
    const before = previous.get(file.id)
    if (before !== undefined && before.header === file.header) {
      plan.items.push(before.item)
      plan.shown.set(file.id, before)
      if (before.loadedInFull) plan.keptInFull.push(file.path)
      continue
    }
    const version = before === undefined ? 0 : (before.item.version ?? 0) + 1
    const item = toDiffItem(file, version)
    plan.items.push(item)
    plan.shown.set(file.id, { item, path: file.path, header: file.header, loadedInFull: false })
    if (before?.loadedInFull === true && file.kind === "tooLarge") plan.refetch.push(file.path)
  }
  return plan
}
