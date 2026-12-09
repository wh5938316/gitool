// The app's version and the decision whether a commit on main is released. Shared by
// scripts/release/set-version.ts (one command writes the version everywhere), scripts/release/ci.ts
// (what the release workflow runs) and tests/release.test.ts, so the checks in `pnpm check` and in
// the workflow are the same code.
//
// The version is written in five places that must agree: src-tauri/tauri.conf.json (the one the
// bundle and the release take), package.json, the workspace version in Cargo.toml (both crates
// inherit it) and the two workspace packages' entries in Cargo.lock. Cargo.lock is edited as text:
// that is byte for byte what `cargo update --workspace` writes for a version change, and it needs
// neither cargo nor the network.
//
// Node runs these scripts as they are (its type stripping), so they use only erasable syntax. They
// import nothing from node_modules: the release workflow runs them before (or without) installing
// any packages.
import { readFileSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"

export const root = resolve(import.meta.dirname, "../..")

/**
 * One place the version is written: the file, what it is, and a pattern whose first group is the
 * version itself. A pattern must match exactly once, or nothing is read or written.
 */
type Place = { file: string; what: string; pattern: RegExp }

export const PLACES: ReadonlyArray<Place> = [
  {
    file: "src-tauri/tauri.conf.json",
    what: "the app's version",
    // Top level only: two spaces in, as the file is formatted.
    pattern: /^ {2}"version": "([^"\n]*)"/m,
  },
  { file: "package.json", what: "the package's version", pattern: /^ {2}"version": "([^"\n]*)"/m },
  {
    file: "Cargo.toml",
    what: "[workspace.package] version",
    // The first `version =` of the section, before the next section header.
    pattern: /^\[workspace\.package\]\n(?:[^[\n][^\n]*\n|\n)*?version = "([^"\n]*)"$/m,
  },
  {
    file: "Cargo.lock",
    what: "the gitool package",
    pattern: /^\[\[package\]\]\nname = "gitool"\nversion = "([^"\n]*)"$/m,
  },
  {
    file: "Cargo.lock",
    what: "the gitool-core package",
    pattern: /^\[\[package\]\]\nname = "gitool-core"\nversion = "([^"\n]*)"$/m,
  },
]

/**
 * A version the release takes: MAJOR.MINOR.PATCH, digits only, no leading zeros. Semver also allows
 * pre-release and build parts; they are refused because the app's Info.plist takes the version as
 * CFBundleShortVersionString, which Apple defines as three period-separated integers.
 */
export function isReleaseVersion(version: string): boolean {
  return /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version)
}

/** Negative, zero or positive as `a` is lower than, equal to or higher than `b` (both valid). */
export function compareVersions(a: string, b: string): number {
  const left = a.split(".").map(BigInt)
  const right = b.split(".").map(BigInt)
  for (const [index, part] of left.entries()) {
    const other = right[index] ?? 0n
    if (part !== other) return part < other ? -1 : 1
  }
  return 0
}

/** Where the version of `place` is in `text`: its start and end. Throws unless found once. */
function locate(text: string, place: Place): { start: number; end: number } {
  const found: Array<{ start: number; end: number }> = []
  for (const match of text.matchAll(new RegExp(place.pattern.source, "gmd"))) {
    const span = match.indices?.[1]
    if (span !== undefined) found.push({ start: span[0], end: span[1] })
  }
  const [only] = found
  if (only === undefined || found.length > 1)
    throw new Error(
      `${place.file}: ${place.what} found ${found.length} times, expected exactly once`
    )
  return only
}

export type Reading = { file: string; what: string; version: string }

/** The version in every place, in `PLACES` order. Throws when a place is not found exactly once. */
export function readVersions(at: string = root): Array<Reading> {
  const texts = new Map<string, string>()
  return PLACES.map((place) => {
    const text = texts.get(place.file) ?? readFileSync(join(at, place.file), "utf8")
    texts.set(place.file, text)
    const { start, end } = locate(text, place)
    return { file: place.file, what: place.what, version: text.slice(start, end) }
  })
}

/**
 * The version, when every place has the same release version; otherwise what is wrong, one line
 * each.
 */
export function checkVersions(
  at: string = root
): { version: string; problems: [] } | { version: null; problems: Array<string> } {
  let readings: Array<Reading>
  try {
    readings = readVersions(at)
  } catch (error) {
    return { version: null, problems: [error instanceof Error ? error.message : String(error)] }
  }
  const problems: Array<string> = []
  const [first] = readings
  if (first === undefined) return { version: null, problems: ["no place to read the version"] }
  for (const reading of readings)
    if (reading.version !== first.version)
      problems.push(
        `${reading.file} (${reading.what}) has ${reading.version}, ${first.file} has ${first.version}`
      )
  if (!isReleaseVersion(first.version))
    problems.push(`${first.version} is not a release version (MAJOR.MINOR.PATCH, digits only)`)
  return problems.length === 0
    ? { version: first.version, problems: [] }
    : { version: null, problems }
}

/**
 * Writes `version` in every place and returns the files it changed. Every file is read and every
 * place found before anything is written, so a place that is missing changes nothing. Only the
 * version text is replaced; the rest of each file stays byte for byte.
 */
export function setVersion(version: string, at: string = root): Array<string> {
  if (!isReleaseVersion(version))
    throw new Error(`${version} is not a release version (MAJOR.MINOR.PATCH, digits only)`)
  const texts = new Map<string, string>()
  for (const place of PLACES) {
    const text = texts.get(place.file) ?? readFileSync(join(at, place.file), "utf8")
    const { start, end } = locate(text, place)
    texts.set(place.file, text.slice(0, start) + version + text.slice(end))
  }
  const changed: Array<string> = []
  for (const [file, text] of texts) {
    if (readFileSync(join(at, file), "utf8") === text) continue
    writeFileSync(join(at, file), text)
    changed.push(file)
  }
  return changed
}

export type Decision =
  | { action: "release"; version: string; tag: string; previous: string | null }
  | { action: "skip"; version: string; tag: string; reason: string }
  | { action: "error"; reason: string }

/** The tag a version is released under. */
export function tagOf(version: string): string {
  return `v${version}`
}

/**
 * Whether the commit whose version is `current` is released, given the repository's tags.
 *
 * - The version is not a release version: an error.
 * - Its tag exists: skip, quietly (this is every push that does not change the version). This is
 *   checked first, so it holds even when a higher version has been released since.
 * - It is lower than the highest released version: an error (the version went backwards).
 * - Otherwise: release it; `previous` is the highest released version's tag, or null when nothing
 *   has been released.
 *
 * Only tags of the form `v<release version>` count; any other tag is ignored.
 */
export function decide(current: string, tags: ReadonlyArray<string>): Decision {
  if (!isReleaseVersion(current))
    return {
      action: "error",
      reason: `${current} is not a release version (MAJOR.MINOR.PATCH, digits only)`,
    }
  const tag = tagOf(current)
  if (tags.includes(tag))
    return { action: "skip", version: current, tag, reason: `${tag} is already released` }
  const released = tags
    .filter((each) => each.startsWith("v") && isReleaseVersion(each.slice(1)))
    .map((each) => each.slice(1))
    .toSorted(compareVersions)
  const highest = released.at(-1)
  if (highest !== undefined && compareVersions(current, highest) < 0)
    return {
      action: "error",
      reason: `${current} is lower than the highest released version, ${highest}`,
    }
  return {
    action: "release",
    version: current,
    tag,
    previous: highest === undefined ? null : tagOf(highest),
  }
}

/**
 * The line that starts the install steps in a release's description: what `changesOnly` cuts at.
 * The lines before it are a fixed heading and commit subjects each after "- ", so none of them
 * can be it.
 */
export const INSTALL_HEADING = "## Installing"

/**
 * How to install a release, after README.md's "Opening it the first time" (the release page has
 * them; the app's update dialog does not, see `changesOnly`). Markdown, as GitHub shows it.
 */
export const INSTALL_STEPS = [
  INSTALL_HEADING,
  "",
  "1. Drag gitool to Applications.",
  "2. Before opening it, run this in Terminal:",
  "",
  "   ```sh",
  "   xattr -dr com.apple.quarantine /Applications/gitool.app",
  "   ```",
  "",
  "gitool is not notarized by Apple, so macOS refuses to open a downloaded copy; this line " +
    "removes the download mark. Do it only for a copy you got from this repository's releases.",
  "",
  "More in README.md, under “Releases”.",
].join("\n")

/**
 * The release's description: one line per commit subject since the previous release (oldest
 * last, as `git log` gives them), then how to install it.
 */
export function releaseNotes(subjects: ReadonlyArray<string>, previous: string | null): string {
  const heading = previous === null ? "First release." : `Changes since ${previous}:`
  const lines = subjects.map((subject) => `- ${subject}`)
  return [heading, "", ...lines, "", INSTALL_STEPS, ""].join("\n")
}

/**
 * A release's description without its install steps, for latest.json (the app's update dialog
 * shows it as plain text, to someone who has it installed already): what comes before the line
 * that is `INSTALL_HEADING`, its blank lines at the end dropped. Without that line, as it is.
 */
export function changesOnly(notes: string): string {
  const lines = notes.split("\n")
  const at = lines.indexOf(INSTALL_HEADING)
  if (at === -1) return notes
  const before = lines.slice(0, at)
  while (before.length > 0 && before.at(-1)?.trim() === "") before.pop()
  return `${before.join("\n")}\n`
}
