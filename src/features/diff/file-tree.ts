/**
 * The changed files as a tree of folders, for the file lists' tree view (`diff/FileList`,
 * `staging/StagingList`), and the tree laid flat into rows with their depth, which is what the
 * lists' virtual rows are.
 *
 * A folder that holds no changed file of its own and just one folder is shown as one row with
 * that folder (`crates/doc-extract`), down to the first folder that holds files or more than one
 * folder. In each folder the folders come first, then the files, each by name in code unit order
 * (as git sorts paths, and as the flat list is sorted). Two records of one path (a deletion
 * staged while the file is still there) keep the order they were given in.
 */

/** A file of a list: its key (unique in the list) and its path (two keys can share one). */
export type TreeFile = { key: string; path: string }

export type Folder<T extends TreeFile = TreeFile> = {
  /** From the top of the checkout, without a trailing slash; "" for the top itself. */
  path: string
  /** What its row says: its own name, or the names of the folders it stands for, joined by "/". */
  name: string
  folders: Array<Folder<T>>
  files: Array<T>
}

/** A row of the tree laid flat: a folder, open or not, or a file; both with their depth. */
export type TreeRow<T extends TreeFile = TreeFile> =
  | { kind: "folder"; path: string; name: string; depth: number; open: boolean }
  | { kind: "file"; file: T; depth: number }

const byCodeUnit = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

/** The last part of a path. */
export const fileName = (path: string) => path.slice(path.lastIndexOf("/") + 1)

type Building<T extends TreeFile> = Folder<T> & { byName: Map<string, Building<T>> }

function newFolder<T extends TreeFile>(path: string, name: string): Building<T> {
  return { path, name, folders: [], files: [], byName: new Map() }
}

/** Joins a folder with its only folder while it holds no file of its own, then its folders. */
function finish<T extends TreeFile>(folder: Building<T>, top: boolean): Folder<T> {
  let shown: Building<T> = folder
  let name = folder.name
  if (!top)
    while (shown.files.length === 0 && shown.byName.size === 1) {
      const only: Building<T> | undefined = shown.byName.values().next().value
      if (only === undefined) break
      name = `${name}/${only.name}`
      shown = only
    }
  return {
    path: shown.path,
    name,
    folders: [...shown.byName.values()]
      .map((child) => finish(child, false))
      .toSorted((a, b) => byCodeUnit(a.name, b.name)),
    files: shown.files.toSorted((a, b) => byCodeUnit(fileName(a.path), fileName(b.path))),
  }
}

/** The files as a tree; the top folder (path "") is not shown itself. */
export function buildTree<T extends TreeFile>(files: ReadonlyArray<T>): Folder<T> {
  const top = newFolder<T>("", "")
  for (const file of files) {
    const parts = file.path.split("/")
    let folder = top
    for (const part of parts.slice(0, -1)) {
      let next = folder.byName.get(part)
      if (next === undefined) {
        next = newFolder<T>(folder.path === "" ? part : `${folder.path}/${part}`, part)
        folder.byName.set(part, next)
      }
      folder = next
    }
    folder.files.push(file)
  }
  return finish(top, true)
}

/**
 * The rows of the tree, top down: each folder, then (when it is open, that is not in
 * `collapsed`, by path) what is in it one level deeper; a folder's files after its folders.
 */
export function flattenTree<T extends TreeFile>(
  top: Folder<T>,
  collapsed: ReadonlySet<string>
): Array<TreeRow<T>> {
  const rows: Array<TreeRow<T>> = []
  const walk = (folder: Folder<T>, depth: number) => {
    for (const child of folder.folders) {
      const open = !collapsed.has(child.path)
      rows.push({ kind: "folder", path: child.path, name: child.name, depth, open })
      if (open) walk(child, depth + 1)
    }
    for (const file of folder.files) rows.push({ kind: "file", file, depth })
  }
  walk(top, 0)
  return rows
}

/**
 * The files of a list as one string, the shape of its tree: a list whose files only fill in
 * (line counts arriving as a diff streams in) keeps the same string, so its tree is not built
 * again for that. Read back with `filesOf`.
 */
export const shapeOf = (files: ReadonlyArray<TreeFile>) =>
  files.map((file) => `${file.key}\u0000${file.path}`).join("\u0001")

export function filesOf(shape: string): Array<TreeFile> {
  if (shape === "") return []
  return shape.split("\u0001").map((line) => {
    const at = line.indexOf("\u0000")
    return { key: line.slice(0, at), path: line.slice(at + 1) }
  })
}

/**
 * Where a list scrolled `scrollTop` into its rows (`before`, by key, all `rowHeight` high) must
 * scroll to keep the row at its top (or, if that went, the next one still there) where it was
 * when the rows become `after`; undefined to leave it be. A list at its top stays at its top.
 */
export function keptTop(
  before: ReadonlyArray<string>,
  after: ReadonlyArray<string>,
  scrollTop: number,
  rowHeight: number
): number | undefined {
  if (scrollTop < 1 || before.length === 0) return undefined
  const first = Math.floor(scrollTop / rowHeight)
  const offset = scrollTop - first * rowHeight
  const at = new Map(after.map((key, index) => [key, index]))
  for (let index = first; index < before.length; index += 1) {
    const key = before[index]
    const now = key === undefined ? undefined : at.get(key)
    if (now === undefined) continue
    const want = (now - (index - first)) * rowHeight + offset
    return Math.abs(want - scrollTop) < 0.5 ? undefined : Math.max(0, want)
  }
  return undefined
}
