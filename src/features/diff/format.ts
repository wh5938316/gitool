const numbers = new Intl.NumberFormat("en-US")
const oneDecimal = new Intl.NumberFormat("en-US", { maximumFractionDigits: 1 })

export function formatCount(value: number): string {
  return numbers.format(value)
}

/** Decimal units, as Finder shows file sizes. */
export function formatBytes(bytes: number): string {
  if (bytes < 1000) return `${bytes} B`
  if (bytes < 1_000_000) return `${oneDecimal.format(bytes / 1000)} KB`
  return `${oneDecimal.format(bytes / 1_000_000)} MB`
}

/** The parent directory part of a path, with a trailing slash, and the file name. */
export function splitPath(path: string): { directory: string; name: string } {
  const slash = path.lastIndexOf("/")
  return slash === -1
    ? { directory: "", name: path }
    : { directory: path.slice(0, slash + 1), name: path.slice(slash + 1) }
}
