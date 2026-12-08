import table from "@/features/diff/file-icons.json"

/**
 * Which file type icon a file gets, as VS Code picks one from the Symbols theme
 * (scripts/file-icons/update.ts copies the icons into public/file-icons/ and writes the table):
 * the file's whole name, then its extensions from the longest ("d.ts" before "ts"), then, the
 * same way, the names and extensions of the languages the theme marks by language (VS Code
 * reaches those through the language it detects a file as; gitool detects none), and otherwise
 * the plain document. Names and extensions are matched whatever their case, as VS Code does. A
 * name starting with a dot counts what follows the dot as its extension (".gitignore" is
 * "gitignore"), also as VS Code does.
 */

type Table = Record<string, string>

const names: Table = table.names
const extensions: Table = table.extensions
const languageNames: Table = table.languageNames
const languageExtensions: Table = table.languageExtensions

/** The last part of a path. */
const baseName = (path: string) => path.slice(path.lastIndexOf("/") + 1)

/** A file name's extensions, the longest first: "lib.d.ts" → "d.ts", "ts". */
function extensionsOf(name: string): Array<string> {
  const found: Array<string> = []
  for (let at = name.indexOf("."); at !== -1; at = name.indexOf(".", at + 1))
    if (at + 1 < name.length) found.push(name.slice(at + 1))
  return found
}

function lookUp(name: string, byName: Table, byExtension: Table): string | undefined {
  const own = byName[name]
  if (own !== undefined) return own
  for (const extension of extensionsOf(name)) {
    const found = byExtension[extension]
    if (found !== undefined) return found
  }
  return undefined
}

/** The name of the icon (its file in public/file-icons/, less ".svg") for the file at `path`. */
export function fileIconOf(path: string): string {
  const name = baseName(path).toLowerCase()
  return (
    lookUp(name, names, extensions) ??
    lookUp(name, languageNames, languageExtensions) ??
    table.fallback
  )
}

/** A folder's icon, open (its files shown) or not. */
export const folderIconOf = (open: boolean) => (open ? table.folderOpen : table.folder)

/** Where the page loads an icon from: the app's own files, never the network. */
export const iconUrl = (icon: string) => `${import.meta.env.BASE_URL}file-icons/${icon}.svg`
