// Takes the file type icons of the changed-file lists from Symbols (miguelsolorio/vscode-symbols,
// MIT) at one fixed commit: the SVGs the lists can show, copied byte for byte into
// public/file-icons/ with the licence, and the table from file names to icons that
// src/features/diff/file-icons.ts reads, worked out from the theme's own
// src/symbol-icon-theme.json.
//
//   node scripts/file-icons/update.ts [--from <unpacked repository>]      write them
//   node scripts/file-icons/update.ts --check [--from <unpacked repository>]
//                                       compare what is in the repository with what would be
//                                       written; exit 1 on any difference
//
// Without --from it downloads the commit's archive from GitHub into a fresh temporary folder
// (deleted afterwards). Run from anywhere; paths are the repository's.
import { execFileSync } from "node:child_process"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { basename, join, resolve } from "node:path"
import { parseArgs } from "node:util"

const REPOSITORY = "miguelsolorio/vscode-symbols"
const COMMIT = "a405d32cca082d838ad7739b6d0044dea9dbbb79"
/**
 * Icons bigger than this are left out (at this commit seven detailed logos of build tools, site
 * generators and Jenkins, nearly half of the set's bytes, each for a few config file names), and
 * so would be one that is not an SVG (the set has a PNG, no file mapped to it): a file they would
 * mark falls through to its extension's icon. The run prints which.
 */
const MAX_ICON_BYTES = 20 * 1024
/** Upstream has no expanded-folder entry in its theme, but ships the icon. */
const FOLDER = "folder"
const FOLDER_OPEN = "folder-open"

/**
 * What VS Code reaches through the language a file is detected as: the theme maps some icons
 * only by language id (`languageIds`), and gitool detects no languages. These are the usual
 * extensions and names of those languages as VS Code's own language support lists them (and
 * `vue`, from the Vue extension, the one language that is not built in). They never override
 * the theme's own extensions and names: they are looked at only after those (see
 * file-icons.ts).
 */
const LANGUAGES: Record<string, { extensions?: Array<string>; names?: Array<string> }> = {
  typescript: { extensions: ["mts", "cts"] },
  javascript: { extensions: ["es6", "pac"] },
  json: { extensions: ["webmanifest", "har", "jsonld", "geojson"] },
  markdown: { extensions: ["markdown", "mkd", "mdwn", "mdown", "markdn", "mdtxt", "mdtext"] },
  python: { extensions: ["pyi", "pyw", "rpy", "gyp", "gypi", "ipy"] },
  cpp: {
    extensions: ["hpp", "hh", "hxx", "ino", "inl", "ipp", "ixx", "tpp", "cppm", "ccm", "cxxm"],
  },
  "objective-c": { extensions: ["m"] },
  csharp: { extensions: ["cake"] },
  php: { extensions: ["php", "php4", "php5", "phtml", "ctp"] },
  ruby: {
    extensions: ["rbx", "rjs", "gemspec", "rake", "ru", "podspec", "rbi"],
    names: ["rakefile", "gemfile", "podfile", "vagrantfile", "brewfile", "fastfile"],
  },
  perl: { extensions: ["pl", "pm", "pod", "psgi"] },
  r: { extensions: ["rhistory", "rprofile"] },
  sql: { extensions: ["dsql"] },
  java: { extensions: ["jav"] },
  xml: {
    extensions: ["xaml", "xib", "storyboard", "props", "targets", "nuspec", "rss", "atom", "xul"],
  },
  html: { extensions: ["xhtml", "xht", "asp", "aspx", "jshtm", "volt", "ejs", "rhtml"] },
  yaml: { extensions: ["eyaml", "eyml", "cff"] },
  dockerfile: { extensions: ["containerfile"], names: ["containerfile"] },
  makefile: { extensions: ["mak", "mk"], names: ["makefile", "gnumakefile"] },
  shellscript: {
    extensions: [
      "bashrc",
      "bash_aliases",
      "bash_profile",
      "bash_login",
      "bash_logout",
      "profile",
      "zshrc",
      "zprofile",
      "zlogin",
      "zlogout",
      "zshenv",
      "zsh-theme",
      "cshrc",
      "tcshrc",
      "ebuild",
      "eclass",
      "xprofile",
    ],
    names: ["pkgbuild", "apkbuild", ".envrc"],
  },
  powershell: { extensions: ["psrc"] },
  ignore: {
    extensions: ["gitignore_global", "git-blame-ignore-revs", "npmignore", "vscodeignore"],
  },
  properties: {
    extensions: ["properties", "cfg", "conf", "directory", "gitconfig", "gitmodules", "repo"],
  },
  fsharp: { extensions: ["fsscript"] },
  clojure: { extensions: ["clj", "cljs", "cljc", "cljx", "clojure", "edn"] },
  coffeescript: { extensions: ["coffee", "cson", "iced"] },
  handlebars: { extensions: ["handlebars", "hbs", "hjs"] },
  razor: { extensions: ["razor"] },
  vb: { extensions: ["brs", "bas", "vba"] },
  latex: { extensions: ["ctx"] },
  tex: { extensions: ["bbx", "cbx"] },
  hlsl: { extensions: ["hlsl", "hlsli", "fx", "fxh", "vsh", "psh", "cginc", "compute"] },
  vue: { extensions: ["vue"] },
}

const root = resolve(import.meta.dirname, "../..")
const ICONS_DIR = join(root, "public/file-icons")
const TABLE = join(root, "src/features/diff/file-icons.json")
const LICENSE = "LICENSE.txt"

const print = (line: string) => {
  process.stdout.write(`${line}\n`)
}

const { values } = parseArgs({
  options: { from: { type: "string" }, check: { type: "boolean", default: false } },
})

type Theme = {
  iconDefinitions: Record<string, { iconPath: string }>
  fileExtensions: Record<string, string>
  fileNames: Record<string, string>
  languageIds: Record<string, string>
  file: string
}

function isTheme(value: unknown): value is Theme {
  if (typeof value !== "object" || value === null) return false
  return ["iconDefinitions", "fileExtensions", "fileNames", "languageIds", "file"].every(
    (key) => key in value
  )
}

/** The unpacked repository at COMMIT: given, or downloaded into `scratch`. */
function sourceIn(scratch: string): string {
  if (values.from !== undefined) return resolve(values.from)
  const archive = join(scratch, "symbols.tgz")
  execFileSync("/usr/bin/curl", [
    "--fail",
    "--silent",
    "--show-error",
    "--location",
    "--max-time",
    "120",
    "--output",
    archive,
    `https://codeload.github.com/${REPOSITORY}/tar.gz/${COMMIT}`,
  ])
  const unpacked = join(scratch, "unpacked")
  mkdirSync(unpacked)
  execFileSync("/usr/bin/tar", ["-xzf", archive, "-C", unpacked])
  const [top] = readdirSync(unpacked)
  if (top === undefined || !top.endsWith(COMMIT))
    throw new Error(`the archive holds ${top ?? "nothing"}, not the commit ${COMMIT}`)
  return join(unpacked, top)
}

/** Keys lowercased (VS Code matches names and extensions case-insensitively); two that meet must agree. */
function lowered(table: Record<string, string>, what: string): Map<string, string> {
  const out = new Map<string, string>()
  for (const [key, icon] of Object.entries(table)) {
    const lower = key.toLowerCase()
    const before = out.get(lower)
    if (before !== undefined && before !== icon)
      throw new Error(`${what}: ${key} is ${icon}, but another spelling of it is ${before}`)
    out.set(lower, icon)
  }
  return out
}

const sortedObject = (map: ReadonlyMap<string, string>) =>
  Object.fromEntries([...map].toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))

/** What would be written: file name → bytes, for the icons folder and the table. */
function build(source: string): { icons: Map<string, Buffer>; table: string; left: Array<string> } {
  const themeRead: unknown = JSON.parse(
    readFileSync(join(source, "src/symbol-icon-theme.json"), "utf8")
  )
  if (!isTheme(themeRead)) throw new Error("src/symbol-icon-theme.json is not an icon theme")
  const theme = themeRead
  const licence = readFileSync(join(source, "LICENSE"), "utf8")

  // Each definition's file, by its name without .svg (what the table and the folder use).
  const fileOf = new Map<string, string>()
  for (const [id, definition] of Object.entries(theme.iconDefinitions))
    fileOf.set(id, join(source, "src", definition.iconPath))
  fileOf.set(FOLDER_OPEN, join(source, "src/icons/folders", `${FOLDER_OPEN}.svg`))
  // A name must say which file it is: files/ and folders/ could have one each.
  const fileByName = new Map<string, string>()
  for (const file of fileOf.values()) {
    const other = fileByName.get(basename(file))
    if (other !== undefined && other !== file) throw new Error(`${file} and ${other} share a name`)
    fileByName.set(basename(file), file)
  }
  const nameOf = (id: string) => {
    const file = fileOf.get(id)
    if (file === undefined) throw new Error(`no icon is defined as ${id}`)
    return basename(file, ".svg")
  }
  const leftOut = (id: string) => {
    const file = fileOf.get(id)
    return file !== undefined && (!file.endsWith(".svg") || statSync(file).size > MAX_ICON_BYTES)
  }
  const keep = (table: Map<string, string>) =>
    new Map([...table].filter(([, id]) => !leftOut(id)).map(([key, id]) => [key, nameOf(id)]))

  const names = keep(lowered(theme.fileNames, "fileNames"))
  const extensions = keep(lowered(theme.fileExtensions, "fileExtensions"))
  const languageNames = new Map<string, string>()
  const languageExtensions = new Map<string, string>()
  for (const [language, { extensions: exts = [], names: files = [] }] of Object.entries(
    LANGUAGES
  )) {
    const id = theme.languageIds[language]
    if (id === undefined) throw new Error(`the theme has no icon for the language ${language}`)
    if (leftOut(id)) continue
    for (const ext of exts) if (!extensions.has(ext)) languageExtensions.set(ext, nameOf(id))
    for (const file of files) if (!names.has(file)) languageNames.set(file, nameOf(id))
  }

  const used = new Set([
    ...names.values(),
    ...extensions.values(),
    ...languageNames.values(),
    ...languageExtensions.values(),
    nameOf(theme.file),
    nameOf(FOLDER),
    nameOf(FOLDER_OPEN),
  ])
  const icons = new Map<string, Buffer>()
  for (const [id, file] of fileOf) {
    const name = nameOf(id)
    if (!used.has(name) || icons.has(`${name}.svg`)) continue
    const bytes = readFileSync(file)
    if (!bytes.subarray(0, 512).toString().includes("<svg")) throw new Error(`${file} is no SVG`)
    icons.set(`${name}.svg`, bytes)
  }
  icons.set(
    LICENSE,
    Buffer.from(
      `The file type icons in this folder are from Symbols by Miguel Solorio,\n` +
        `https://github.com/${REPOSITORY}, commit ${COMMIT}, copied unchanged by\n` +
        `scripts/file-icons/update.ts (icons over ${MAX_ICON_BYTES / 1024} KiB, and any that is not an SVG, left out).\nIts licence:\n\n${licence}`
    )
  )

  const table = {
    source: `https://github.com/${REPOSITORY}/tree/${COMMIT}`,
    fallback: nameOf(theme.file),
    folder: nameOf(FOLDER),
    folderOpen: nameOf(FOLDER_OPEN),
    names: sortedObject(names),
    extensions: sortedObject(extensions),
    languageNames: sortedObject(languageNames),
    languageExtensions: sortedObject(languageExtensions),
  }
  // The icons the theme gives some file that are left out, for the run to say.
  const mapped = new Set([
    ...Object.values(theme.fileNames),
    ...Object.values(theme.fileExtensions),
    ...Object.values(theme.languageIds),
  ])
  const left = [...mapped].filter(leftOut).toSorted()
  return { icons, table: `${JSON.stringify(table, null, 2)}\n`, left }
}

function differences(built: ReturnType<typeof build>): Array<string> {
  const found: Array<string> = []
  const present = existsSync(ICONS_DIR) ? new Set(readdirSync(ICONS_DIR)) : new Set<string>()
  for (const [file, bytes] of built.icons) {
    if (!present.has(file)) found.push(`public/file-icons/${file}: missing`)
    else if (!readFileSync(join(ICONS_DIR, file)).equals(bytes))
      found.push(`public/file-icons/${file}: differs`)
  }
  for (const file of present)
    if (!built.icons.has(file)) found.push(`public/file-icons/${file}: not from the source`)
  const table = existsSync(TABLE) ? readFileSync(TABLE, "utf8") : undefined
  if (table !== built.table) found.push("src/features/diff/file-icons.json: differs")
  return found
}

const scratch = mkdtempSync(join(tmpdir(), "file-icons-"))
try {
  const built = build(sourceIn(scratch))
  print(`left out: ${built.left.length === 0 ? "none" : built.left.join(", ")}`)
  if (values.check) {
    const found = differences(built)
    for (const line of found) print(line)
    print(
      found.length === 0
        ? `same as ${REPOSITORY} at ${COMMIT}: ${built.icons.size - 1} icons and the table`
        : `${found.length} differences`
    )
    process.exitCode = found.length === 0 ? 0 : 1
  } else {
    rmSync(ICONS_DIR, { recursive: true, force: true })
    mkdirSync(ICONS_DIR, { recursive: true })
    for (const [file, bytes] of built.icons) writeFileSync(join(ICONS_DIR, file), bytes)
    writeFileSync(TABLE, built.table)
    const bytes = [...built.icons].reduce((sum, [, content]) => sum + content.length, 0)
    print(
      `wrote ${built.icons.size - 1} icons (${Math.round(bytes / 1024)} KiB with the licence) and the table`
    )
  }
} finally {
  rmSync(scratch, { recursive: true, force: true })
}
