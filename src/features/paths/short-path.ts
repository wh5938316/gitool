/**
 * How a path is shortened on screen; the whole path is always one hover away.
 *
 * - `name`: the last part, which names a repository or a checkout well enough.
 * - `tail`: the last three parts, for programs and PATH folders: every git is called
 *   `git`, and the folders above it are what tell one from another.
 */
export type PathForm = "name" | "tail"

const TAIL_PARTS = 3

/** The parts of an absolute or relative path, without empty ones (doubled or trailing `/`). */
function partsOf(path: string): Array<string> {
  return path.split("/").filter((part) => part !== "")
}

/** The last part of `path`; the root stays `/`. */
export function lastPart(path: string): string {
  return partsOf(path).at(-1) ?? (path.startsWith("/") ? "/" : path)
}

/** The last `count` parts of `path`, after `…/` when there were more; whole when not. */
export function tail(path: string, count: number): string {
  const parts = partsOf(path)
  if (parts.length <= count) return path.startsWith("/") ? `/${parts.join("/")}` : parts.join("/")
  return `…/${parts.slice(-count).join("/")}`
}

export function shortPath(path: string, form: PathForm): string {
  return form === "name" ? lastPart(path) : tail(path, TAIL_PARTS)
}

/**
 * `text` cut into its runs of plain text and the occurrences of `paths` in it, longest path
 * first where two start at the same place.
 */
export function splitByPaths(
  text: string,
  paths: ReadonlyArray<string>
): Array<{ text: string; path: boolean }> {
  const wanted = paths.filter((path) => path !== "").toSorted((a, b) => b.length - a.length)
  const parts: Array<{ text: string; path: boolean }> = []
  let plain = ""
  let at = 0
  while (at < text.length) {
    const found = wanted.find((path) => text.startsWith(path, at))
    if (found === undefined) {
      plain += text[at]
      at += 1
      continue
    }
    if (plain !== "") parts.push({ text: plain, path: false })
    plain = ""
    parts.push({ text: found, path: true })
    at += found.length
  }
  if (plain !== "") parts.push({ text: plain, path: false })
  return parts
}
