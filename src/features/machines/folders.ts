import type { Repository } from "@/lib/bindings/Repository"

/**
 * Paths of another machine's folders, as its helper writes them (absolute, no trailing slash
 * but the root's): only text, put together and taken apart here to be sent back to the same
 * helper, never used as a path on this Mac.
 */

/** The folder `path` is in; null for the root. */
export function parentOf(path: string): string | null {
  if (path === "/") return null
  const cut = path.lastIndexOf("/")
  return cut <= 0 ? "/" : path.slice(0, cut)
}

/** The folder `name` in `folder`. */
export const childOf = (folder: string, name: string) =>
  folder === "/" ? `/${name}` : `${folder}/${name}`

/**
 * Where choosing a repository's folder on a machine starts: the folder the most recently
 * registered of `repositories` is in, or the helper's home folder (null) when there is none.
 */
export function startFolder(repositories: ReadonlyArray<Repository> | undefined): string | null {
  let latest: Repository | undefined
  for (const each of repositories ?? [])
    if (
      latest === undefined ||
      each.addedAt > latest.addedAt ||
      (each.addedAt === latest.addedAt && each.id > latest.id)
    )
      latest = each
  return latest === undefined ? null : parentOf(latest.path)
}
